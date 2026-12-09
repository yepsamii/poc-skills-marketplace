# Puku Skills Service — Design Docs

Central skills hub for Puku (Cowork Desktop, Code, Desktop Chat, Web Chat).
Extends the existing `puku-skills-service` Cloudflare Worker; this repo's PoC
(`backend/` — skills.sh sync into SQLite) proved the marketplace ingestion path.

| Doc | What it covers |
|-----|----------------|
| [01-requirements.md](./01-requirements.md) | Functional / non-functional requirements, scope, non-goals |
| [02-system-design.md](./02-system-design.md) | Architecture, components, data model, storage layout, API, key flows |
| [03-decisions.md](./03-decisions.md) | Decision records (ADR-001 … ADR-015) with alternatives and trade-offs |

Diagrams are Mermaid (render on GitHub / VS Code), coloured with the CP AXTRA
palette:

| Colour | Hex | Used for |
|--------|-----|----------|
| CP AXTRA Blue | `#306FC7` | Skills service (Worker handlers) |
| CP AXTRA Yellow | `#F6C24A` | Clients (Cowork, Code, Chat, Web) |
| Lotus Green | `#43938F` | Storage (D1, R2, KV) |
| Makro Red | `#DA3832` | External / untrusted sources, review gate |

Status: **design, approved scope 2026-12-09**. Not implemented.
