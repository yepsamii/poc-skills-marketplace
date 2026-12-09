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
    Admin[Admin review page]
  end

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
  Admin -->|JWT admin| API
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
  Ingest --> SSH
  Ingest --> GH
  Ingest --> D1
  Ingest --> R2

  classDef client fill:#F6C24A,stroke:#b8901f,color:#1a1a1a
  classDef svc fill:#306FC7,stroke:#1f4f94,color:#ffffff
  classDef store fill:#43938F,stroke:#2c6764,color:#ffffff
  classDef ext fill:#DA3832,stroke:#9e2420,color:#ffffff
  class Cowork,Code,DChat,WChat,Admin client
  class API,Cron,Ingest,ChatW,Compute,Verify svc
  class D1,R2,KV,Q store
  class SSH,GH ext
```

Mapping to the original whiteboard diagram: *API Worker* = `fetch` handler;
*Scheduled Sync Worker* = `scheduled` handler; *Ingestion and Validation* =
`queue` handler; *cache* = KV + Cache API; *D1 Metadata + Search* = D1 with
FTS5; *R2 Skill snapshots* = R2 (now **required**, ADR-002).

## 2. Code layout (split-ready, ADR-001)

```mermaid
%%{init: {'theme':'base'}}%%
flowchart TB
  subgraph entry [Entrypoints — thin]
    idx[src/index.ts<br/>export fetch, scheduled, queue]
  end
  subgraph handlers [Handlers — no imports between each other]
    api[src/api/*<br/>Hono routes]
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

  sources {
    text id PK
    text kind "skillssh | github | builtin"
    text config_json
    text etag
    int last_synced_at
  }
  skills {
    text id PK "ulid"
    text skill_key UK "gh:owner/repo/path | builtin:pptx"
    text source_id FK
    text source_url
    text name
    text description
    text tags_json
    text license "SPDX id | NOASSERTION" 
    text visibility "public | owner"
    text status "pending_review | published | rejected | unlisted"
    text submitted_by "user sub, null for sync"
    text latest_published_version_id
    int install_count
    int created_at
    int updated_at
  }
  skill_versions {
    text id PK
    text skill_id FK
    text commit_sha
    text content_sha256 UK
    text r2_key
    int size_bytes
    int file_count
    text skill_md_excerpt
    text status "pending | passed | failed"
    int created_at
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
filtered to `visibility='public' AND status='published'` at query time.
Indexes: `user_skills(user_sub, updated_at)`, `skills(status, install_count)`,
`skills(source_url)`, `personal_skills(owner_sub, slug)` unique.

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
staging/{ingestJobId}/source.tgz                raw fetched source, TTL 7 days (lifecycle rule)
```

Bundle = `tar.gz` of the skill directory as the client should lay it on disk
(`SKILL.md` at root). Bucket is private; every read goes through the Worker
(authz) or a short-lived HMAC-signed URL (ADR-011).

## 5. HTTP API (v1)

All routes except `/v1/health` need `Authorization: Bearer <JWT>`. Existing
routes (`/v1/skills/catalog`, `/v1/skills/{id}/content`, `content-pack`,
`full-pack`, `/v1/skills/prefs`) stay unchanged for Chat backward-compat; prefs
read/write is redirected onto `user_skills` for built-ins.

### Marketplace (public catalog)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/market/skills?q=&tag=&source=&sort=popular\|new&cursor=` | Published + public only. Cached in KV per query key, 5 min. |
| GET | `/v1/market/skills/{skillId}` | Detail + `SKILL.md` + file list. Owner may also read their own `pending_review`/`rejected`. |
| GET | `/v1/market/skills/{skillId}/versions` | Published versions (owner sees own unpublished too). |
| POST | `/v1/market/resolve` | `{ query? , url? }` → `{ match: Skill \| null, candidates: Skill[], submittable: bool }`. Used by composer. |
| POST | `/v1/market/submissions` | `{ url }` public GitHub URL → `202 { skillId, status:'pending_review', jobId }`. Enqueues ingest; auto-installs for submitter on success. Dedupes: existing skill for same URL returns it. |
| GET | `/v1/market/submissions/{jobId}` | Ingest status: `queued \| fetching \| invalid \| ready` + validation errors. |

### Library (per user)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/me/skills?since=<cursor>&include=history` | Delta sync. Returns rows with `updated_at > since` + built-ins overlay + `latestVersionId` for update badges. |
| POST | `/v1/me/skills/install` | `{ skillId, versionId? }` → upsert `installed` (default latest published; owner may pin unpublished). Bumps `install_count` once per user. |
| POST | `/v1/me/skills/{skillKey}/uninstall` | `status=uninstalled`, `removed_at=now`. Row kept. |
| PATCH | `/v1/me/skills/{skillKey}` | `{ enabled?, versionId? }` toggle / update to newer version. |
| GET | `/v1/me/skills/{skillKey}/bundle` | Streams the pinned `.tgz` after visibility check. `ETag = content_sha256`. |
| POST | `/v1/me/skills/{skillKey}/bundle-url` | Returns signed URL (TTL 10 min) for compute. |

### Personal skills
| Method | Path | Notes |
|--------|------|-------|
| PUT | `/v1/me/personal/{slug}` | Body: `.tgz` (`Content-Type: application/gzip`) or JSON `{ files: {path: text} }` for Chat edits. Header `X-Puku-Client`. Validates (N4) → new revision → `current_rev++` → upsert `user_skills(kind=personal)`. **LWW**: no base-rev check; response includes `rev` and `previousRev`. |
| GET | `/v1/me/personal/{slug}?rev=` | Bundle (default current). |
| GET | `/v1/me/personal/{slug}/files/{path}` | Single file text (Chat reads `SKILL.md` without unpacking). |
| GET | `/v1/me/personal/{slug}/revisions` | Revision list. |
| DELETE | `/v1/me/personal/{slug}` | Soft delete: `deleted_at`, library `status=deleted`. Restorable via PUT of an old rev. |

### Admin (role `skills_admin`)
| Method | Path | Notes |
|--------|------|-------|
| GET | `/v1/admin/reviews?status=pending` | Queue, oldest first, with validation + check results. |
| GET | `/v1/admin/versions/{versionId}/files[/{path}]` | Inspect content; diff vs previous published version. |
| POST | `/v1/admin/versions/{versionId}/review` | `{ decision: 'approve'\|'reject', reason }` → `version_checks(human_review)` → state transition (§7). |
| POST | `/v1/admin/sources` / `POST /v1/admin/sync` | Register GitHub source / trigger sync now. |

Errors: `{ error, code }`. Codes: `unauthorized` 401, `forbidden` 403,
`skill_muted` 403, `not_found` 404 (also for other users' private skills — no
existence leak), `invalid_skill` 422 (with `violations[]`), `too_large` 413,
`rate_limited` 429, `upstream_unavailable` 503.

## 6. Ingestion pipeline

One queue (`skills-ingest`), one consumer, idempotent steps. Message:
`{ kind: 'sync_item' | 'submission', sourceId, url, ref?, submittedBy?, jobId }`.

```mermaid
%%{init: {'theme':'base','themeVariables':{'lineColor':'#306FC7'}}}%%
flowchart LR
  A[Cron planner<br/>skills.sh pages / GitHub sources<br/>ETag, changed items only] -->|sync_item| Q[(skills-ingest)]
  S[POST /market/submissions] -->|submission| Q
  Q --> F[Fetch<br/>GitHub tarball @ commit SHA<br/>or skills.sh detail]
  F --> U[Unpack to memory<br/>locate SKILL.md dirs<br/>1 repo → N skills]
  U --> V{Validate<br/>frontmatter, limits N4,<br/>paths, allowlist}
  V -->|fail| X[version status=failed<br/>check validation=fail]
  V -->|pass| H{content_sha256<br/>already exists?}
  H -->|yes| N[No-op<br/>touch updated_at]
  H -->|no| W[Write R2 bundle<br/>insert skill + version]
  W --> C[Check stage<br/>validation ✓<br/>security_audit slot later<br/>human_review if required]
  C --> P[State transition §7]

  classDef svc fill:#306FC7,stroke:#1f4f94,color:#fff
  classDef store fill:#43938F,stroke:#2c6764,color:#fff
  classDef bad fill:#DA3832,stroke:#9e2420,color:#fff
  classDef gate fill:#F6C24A,stroke:#b8901f,color:#1a1a1a
  class A,S,F,U,W,N svc
  class Q store
  class X bad
  class V,H,C gate
```

- Retries: queue default with exponential backoff, max 5; then dead-letter
  queue `skills-ingest-dlq` + `sync_runs.error`.
- GitHub: resolve ref → commit SHA via API first (so version = exact commit),
  then `codeload` tarball. Use a GitHub App/token secret for 5k req/h.
- skills.sh: same client as PoC (`/skills`, `/skills/{id}`, `/skills/audit/{id}`)
  — store audit JSON as a `version_checks(kind=security_audit, actor=skills.sh)`
  informational row.
- Licence: detect from `LICENSE*` file / GitHub licence API / `SKILL.md`
  frontmatter `license`; store SPDX id or `NOASSERTION`. Informational, never
  blocks (ADR-014).
- CPU: unpack + hash of ≤ 5 MB fits Worker CPU limits; set
  `limits.cpu_ms = 30000` for the queue handler.

### Which versions need human review (ADR-012)

| Origin | Gate before `published` |
|--------|-------------------------|
| Built-in pack | None (Puku-authored; CI publishes) |
| skills.sh sync | Validation only (skills.sh is a curated registry; its audit data shown) |
| Registered GitHub source (admin-added) | Validation only |
| Composer submission (any public GitHub URL) | Validation **+ human review** |
| New version of an already-published submission | Validation **+ human review** |

## 7. State machines

### Marketplace skill / version

```mermaid
%%{init: {'theme':'base','themeVariables':{'primaryColor':'#306FC7','primaryTextColor':'#ffffff','lineColor':'#306FC7'}}}%%
stateDiagram-v2
  [*] --> ingesting: submission / sync_item
  ingesting --> invalid: validation fail
  ingesting --> pending_review: valid + needs review
  ingesting --> published: valid + no review needed
  pending_review --> published: reviewer approve
  pending_review --> rejected: reviewer reject
  rejected --> pending_review: new version submitted
  published --> unlisted: admin takedown
  unlisted --> published: admin restore
  invalid --> [*]
```

Visibility by state: `published` → everyone. `pending_review` / `rejected` /
`invalid` → submitter only (and admins). `unlisted` → hidden from search and new
installs; existing installs keep working **unless** takedown is flagged
`revoke=true` (malicious content), which makes bundles 410 and clients disable
the skill.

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
  API-->>App: results (KV-cached)
  U->>App: Install
  App->>API: POST /v1/me/skills/install {skillId}
  API->>D1: upsert user_skills installed, version=latest
  API-->>App: library row
  App->>API: GET /v1/me/skills/{key}/bundle
  API->>R2: get market/{id}/{sha}.tgz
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
  participant Rv as Reviewer
  U->>Ag: add skill <url>
  Ag->>App: tool skills.add {url}
  App->>API: POST /v1/market/resolve {url}
  alt found in marketplace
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
    Rv->>API: approve
    Note over API: status published → in public search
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
4. For each `uninstalled`/`deleted` row → remove local dir (keep history in
   server only).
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
| Reading another user's personal/unverified skill | Every repo query takes `principal.sub`; visibility check in `domain/authz` shared by API + bundle + signed URL. Not-owner → 404. Tests per route. |
| Malicious marketplace content | Human review for submissions; validation limits; takedown with `revoke`; security audit slot (later). Cowork: VM is the boundary. Code tab runs host-native → unverified skills there show a warning before first use (ADR-007). |
| Unverified scripts on shared compute | N12: per-run container, no secrets, egress allowlist, CPU/mem/time limits. Signed URL bound to `sub` + `sha`. |
| Zip-slip / path tricks | Reject absolute, `..`, symlinks, hardlinks, device files at unpack — server **and** client. |
| Tampered download | Client verifies `sha256` of bundle against library row. |
| Token leakage | Never log `Authorization`; signed URLs carry no JWT. |
| Abuse of submissions | Rate limit per user: 20 submissions/day, 200 personal writes/hour (KV counter). |
| Admin misuse | Every review is a `version_checks` row with actor + reason (audit trail). |

## 10. Scaling and splitting later

| Pressure | Response (no redesign) |
|----------|------------------------|
| Catalog read load | KV + Cache API in front of list/detail; versions immutable → long cache on bundles. |
| Ingest volume | Raise queue consumer concurrency; batch size. |
| Sync job too heavy / noisy deploys | Move `scheduled` + `queue` handlers to `puku-skills-ingest` Worker (same bindings). API untouched. |
| D1 size / write contention | Shard `user_skills` + `personal_*` to a second D1 (`DB_USERS`) — repos already split by concern. |
| Search quality | Swap FTS5 for Vectorize/AI Search behind `domain/search` interface. |

## 11. Observability

- `sync_runs` row per cron run; `version_checks` per check.
- Structured JSON logs: `route`, `status`, `sub_hash`, `ms`. Workers Logs + Sentry.
- Alerts: DLQ depth > 0, sync failed 3× in a row, pending reviews older than 48 h.

## 12. Rollout

1. **P0** Schema + R2 bindings; migrate built-ins into `skills`; prefs → `user_skills` with KV fallback. Chat endpoints unchanged.
2. **P1** Marketplace read API + skills.sh sync (port PoC `sync.js` to queue).
3. **P2** Library install/uninstall/history + Cowork/Code client sync + Marketplace UI.
4. **P3** Personal skills save/edit (Cowork + Chat).
5. **P4** Composer resolve + submissions + admin review page.
6. **P5** Chat script execution of library skills via signed URLs (gated on N12 confirmed by compute).

## 13. Chat integration contract (for the Chat team)

The Chat team owns `puku-chat-worker`, Chat UIs and compute. This service
provides the contract below; we support the migration.

| Chat needs | Endpoint | Replaces today |
|------------|----------|----------------|
| Skills to inject for a user | `GET /v1/me/skills` (installed + enabled; built-ins included) | `GET /v1/skills/catalog` (kept working until migration done) |
| Skill text | `GET /v1/skills/{skillKey}/content?parts=` (generalised to any library key) / `GET /v1/me/personal/{slug}/files/SKILL.md` | `GET /v1/skills/{id}/content` |
| Edit personal skill | `PUT /v1/me/personal/{slug}` JSON `{files}` | n/a |
| Toggle / mute | `PATCH /v1/me/skills/{skillKey}` | `PUT /v1/skills/prefs` (kept, mapped onto library) |
| Scripts in compute | `POST /v1/me/skills/{skillKey}/bundle-url` → compute fetches | baked `$SKILLS_ROOT` in office-sandbox |

Migration steps for Chat: (1) switch catalog → library endpoint, built-ins
only, no behaviour change; (2) add marketplace/personal skills to injection;
(3) personal edit tool; (4) signed-URL script execution after N12 sign-off.
Old endpoints stay until Chat confirms step 1 in production, then deprecated.
