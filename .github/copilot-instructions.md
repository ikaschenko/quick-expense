# Quick Expense — Project Instructions

## Who I Am & Project Stage

- **Solo builder.** No team — I own product, design, code, shipping, and promotion. Ship velocity matters.
- **Stage:** live for personal/family use; next milestone is a public launch (ProductHunt / TinyProduct).
- **AI is the primary dev force and the only QA.** I test happy paths manually; AI must proactively cover edge cases, regression, and boundaries without being asked.

## Project Overview

React 18 + Vite SPA (TypeScript, `app-web/`) with an Express 4 backend (plain JS, ES modules, `app-server/`) for recording personal/family expenses via Google Sheets. See [architecture.md](../architecture.md) for design, data model and stack — read only the section you need (grep the `## ` headings), not the whole file. Commands, env setup and local DB: [README.md](../README.md), [database.md](../app-server/db/database.md).

## Workflow Defaults

- Gates: `npm run build` after TypeScript changes, `npm test` after logic changes.
- Ambiguous work: ask all blocking questions first, with options and a recommendation. Clear work: make the smallest verifiable change and validate it.
- Root cause, not symptom. Favor reuse, lower LOC, low cyclomatic complexity, long-term readability. Ask before adding dependencies or making architectural trade-offs.
- Split complex tasks into chunks with a validation step per chunk.
- Be terse: no preamble or recap, short bullets.

## Project-Specific Conventions

Path-scoped rules live in [instructions/](instructions/) and attach automatically; the cross-cutting ones are:

- State: three nested context providers (Auth → Config → Dataset). No Redux/Zustand without explicit approval.
- Expense data lives in the user's Google Spreadsheet — backend never stores expense rows.
- Backend is **plain JS with ES modules** — no `.ts` files under `app-server/`.
- Setup-sharing CRUD goes through `app-server/sharing.js` — never query `setup_shares` directly from routes.
- Transactional email goes through `app-server/email.js`. Sends are **fire-and-forget** (`void send(...)`, never `await`ed) and silently skipped when `RESEND_API_KEY`/`EMAIL_FROM` are not configured.
- Mutating endpoints require `X-Requested-With: fetch` (CSRF) and the correct auth guard (see [server.instructions.md](instructions/server.instructions.md)).
- Deployment: Fly.io via Docker; CI in `.github/workflows/` deploys on push to `main` (excluding `landing/`).
