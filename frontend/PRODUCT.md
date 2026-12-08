# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Existing codebase: Vite + React 19 (plain CSS, hash routing, react-markdown). Backend is a separate Express + SQLite app in `../backend`.

## Users

Primary user: the builder of the POC, demoing it to stakeholders. Secondary (implied, not confirmed): developers at CP AXTRA who would browse agent skills and copy an install command.

## Product Purpose

A read-only marketplace dashboard that mirrors skills from the skills.sh v1 API. A backend syncs skills into SQLite; this frontend only reads from that backend. Success for the POC: the pipeline (skills.sh API -> SQLite -> UI) is visibly working and the data reads clearly.

## Positioning

Undecided for the POC: a faithful mirror of skills.sh data with CP AXTRA branding. No differentiating mechanism is claimed yet.

## Operating Context

Screens: a searchable, paginated skills list (name, source, installs, install command) and a skill detail page (metadata, security audit results per provider, rendered SKILL.md). Data fields: name, slug, source (owner/repo), installs, install URL, audits (provider, status pass/warn/fail, riskLevel, summary), SKILL.md text. Only the top 50 skills by installs have SKILL.md and audits; others show an explicit "not synced" state.

## Capabilities and Constraints

- Read-only: no accounts, edits, or install actions beyond showing the `npx skills add` command.
- Data is a snapshot in SQLite; freshness is the last sync time (`/api/stats`).
- Terminology: "skill", "source", "installs", "audit".

## Brand Commitments

CP AXTRA palette is mandatory (organization rule): Blue #306FC7, Yellow #F6C24A, Green #43938F (Lotus), Red #DA3832 (Makro). Semantic use: green = audit pass, yellow = warn, red = fail/error, blue = primary/brand. No other binding visual constraints.

## Evidence on Hand

Real data: ~1,000 synced skills in `../backend/data.db`. No testimonials, logos, or brand assets beyond the palette.

## Product Principles

- Data first: installs, source, and audit status are never hidden.
- Honest about gaps: unsynced detail and empty audits are stated, not faked.
- Read-only simplicity: nothing on screen suggests an action the product does not have.

## Accessibility & Inclusion

No product-specific requirement established; keep WCAG AA contrast and keyboard access as a sensible default.
