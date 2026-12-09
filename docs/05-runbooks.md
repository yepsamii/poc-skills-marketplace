# 05 — Runbooks

Alerts land in Sentry project `skill-svc` and the admin dashboard (ADR-023).
Each procedure: symptom → check → fix → verify. Test each once on staging
before the prod seed. Add `--env staging` / `--env production` to commands.

## 1. DLQ depth > 0
- Check: admin Dashboard → DLQ; `ingest_jobs` where `state='failed'`, read `errors_json`.
- Fix: if cause is transient (429/503), **DLQ replay** in the admin panel. If the item is invalid, leave it; it is in `quarantine/`.
- Verify: DLQ depth 0, jobs reach `ready`/`invalid`.

## 2. Relay 401 or relay down
- Check: Dashboard relay health; open Vercel project logs for `skills-relay-*`; confirm `RELAY_SECRET` matches on both sides.
- Fix: redeploy the relay (re-issues OIDC); if secret drifted, set the same value on both and redeploy. Ingest is paused meanwhile, users are unaffected.
- Verify: Dashboard relay check green, then resume the seed.

## 3. Revoke a malicious skill (or takedown request)
- Fix: admin panel → Skills → **Revoke** with reason (or **Unlist**). Cache keys are purged (ADR-026).
- Verify: bundle URL returns 410; skill gone from search; `admin_audit` row exists. Clients disable it on next sync, Chat on next turn.

## 4. Seed stuck or rate limited
- Check: Seed & sync screen; `seed_items` by state; 429 count on Dashboard.
- Panel down: seed keeps running on its own (ADR-030). To pause without the panel: `wrangler d1 execute <db> --command "UPDATE seed_runs SET state='paused' WHERE id='<id>'"`.
- Fix: **Pause**, wait for the window, **Resume**. Failed items: **Retry failed**. Bad run: bulk-unlist by `seed_run_id`.
- Verify: `planned` falls, `failed` stable.

## 5. Restore data
- D1 mistake < 30 days: `wrangler d1 time-travel restore <db> --timestamp <iso>` (staging first if unsure).
- Older, or R2 `personal/` loss: restore from the backup bucket (weekly D1 export, nightly `personal/` copy). Targets RPO 24 h, RTO 4 h.
- Verify: counts of `skills`, `user_skills`, `personal_skills` match expectation; sample bundle sha256.

## 6. Bad deploy
- Fix: `wrangler rollback` to the previous version (gradual deploy: set 0% to the bad version). Migrations are expand/contract, so the old code still works (ADR-025).
- Verify: 5xx rate back to baseline in Sentry.

## 7. Secret rotation
- `RELAY_SECRET`: accept two values for one deploy, then drop the old one.
- `GITHUB_PAT`: create new, set secret, deploy, revoke old.
- `BUNDLE_URL_HMAC_SECRET`: signed URLs live 10 min; rotate off-peak and accept brief 403s on in-flight links.
