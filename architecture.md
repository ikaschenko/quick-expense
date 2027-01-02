# Quick Expense — Architecture Overview

> **Purpose of this document:** Serve as a single onboarding reference for both human developers and AI agents working on this codebase. It covers project structure, technology choices, data flow, authentication, data model, deployment, and key conventions.

---

## 1. What the Application Does

Quick Expense is a small web application for recording personal/family expenses on the go. Users authenticate with Google, connect a Google Spreadsheet as their "database", and then:

- **Add** an expense record (appended as a new row to the sheet).
- **Browse and filter expense history (History):** view the most recent records and search/filter by an optional inclusive date range, comment, category, amount range, and custom columns (client-side, after loading the full dataset).
- **Repeat** a past expense: tapping the Repeat action on a History record pre-fills the Add form with that record's data and today's date.

All expense data lives in the user's own Google Spreadsheet — the application never stores expense rows. The business requirements are documented in detail in `docs/QuickExpense_business-requirements.md`.

---

## 2. High-Level Architecture

The repository contains **two independently deployable artifacts** that share a single Git repo:

```
┌────────────────────────────────────────┐
│  Landing Page  (landing/)              │
│  Static HTML + vanilla JS              │
│  Served by nginx, deployed separately  │
│  Fly.io app: q-expense-landing         │
└────────────────────────────────────────┘

┌────────────────────────────────────────────────────────────────┐
│  Main Application  (everything outside landing/)               │
│                                                                │
│  ┌─────────────────────┐     ┌──────────────────────────────┐  │
│  │  React SPA (app-web/)│────▶│  Express Backend (app-server/)│  │
│  │  Vite + TypeScript   │     │  Node.js, plain JS           │  │
│  │  Port 5173 (dev)     │     │  Port 3001                   │  │
│  └─────────────────────┘     └──────────┬───────────────────┘  │
│                                         │                      │
│                              ┌──────────▼───────────────────┐  │
│                              │  Google Sheets API v4        │  │
│                              │  Google OAuth 2.0            │  │
│                              └──────────────────────────────┘  │
│                                                                │
│  Fly.io app: q-expense-app                                     │
└────────────────────────────────────────────────────────────────┘
```

In production, the Express server also serves the Vite-built `dist/` directory as static files, so the SPA and API run on a single origin.

---

## 3. Folder Structure

```
quick-expense/
├── architecture.md            ← this file
├── Dockerfile                 ← production image for main app (Node 22 + npm build)
├── fly.toml                   ← Fly.io config for q-expense-app
├── index.html                 ← Vite entry HTML (SPA shell)
├── encrypt-tool.html          ← standalone utility page (encryption helper)
├── package.json               ← single package.json for both front-end and back-end
├── tsconfig.json               ← TypeScript config (covers app-web/ and tests/)
├── vite.config.ts             ← Vite + Vitest config, dev proxy /api → :3001
│
├── docs/
│   └── QuickExpense_business-requirements.md
│
├── landing/                   ← independent landing/marketing page
│   ├── Dockerfile             ← nginx:alpine image
│   ├── fly.toml               ← Fly.io config for q-expense-landing
│   ├── index.html             ← self-contained HTML + CSS + JS
│   ├── nginx/default.conf.template ← nginx config; injects the PostHog key at startup
│   └── lang/                  ← i18n language bundles
│       ├── en.js
│       ├── es.js
│       └── i18n.js            ← lightweight i18n runtime
│
├── public/                    ← static assets served by Vite / Express
│   ├── privacy-policy.html    ← required for Google OAuth app verification
│   └── terms-of-service.html  ← required for Google OAuth app verification
│
├── app-server/                ← Express back-end (plain JS, ES modules)
│   ├── index.js               ← app entry: routes, middleware, session setup
│   ├── db.js                  ← PostgreSQL connection pool (pg.Pool)
│   ├── google-client.js       ← Google OAuth helpers (PKCE, token exchange, refresh)
│   ├── google-sheets.js       ← Google Sheets API operations (validate, load, append)
│   ├── store.js               ← PostgreSQL-backed user record and FX backup persistence
│   ├── sharing.js             ← sharing CRUD: list/add/update/remove guest access
│   ├── email.js               ← Resend email sender (fire-and-forget delivery)
│   ├── email-templates.js     ← HTML + plain-text email templates for share/revoke notifications + error-alert/warning-digest alerts
│   ├── analytics.js           ← server-side PostHog delivery of queued `analytics_outbox` events (retry/backoff, fire-and-forget)
│   ├── logger.js               ← winston logger (console + rotating file transports), size-cap sweep, error-alert/warning-digest scheduling, admin log file listing/tailing
│   ├── resilience.js          ← auth middleware (createRequireAuthenticatedUser, requireOwner, requireGuest, requireEditAccess, requireAppAdmin), final error handler (4xx for malformed client input), health check, and graceful shutdown
│   ├── blocked-paths.js       ← server-only list of scanner-probe path patterns (`.env`, `.php`, `wp-*`…) + 404 guard middleware
│   ├── request-context.js     ← AsyncLocalStorage request context (requestId, userId, request summary for logs)
│   ├── validation.js          ← server-side expense input validation
│   ├── utils.js               ← shared backend utilities
│   │
│   ├── config/                ← currency dictionary + Google service account credentials (used in production)
│   │   ├── currencies.json    ← currency dictionary (26 codes) + maxOptional limit
│   │   └── service-account.json ← Google service account credentials; committed to git with `private_key` replaced by the `${GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY}` placeholder (see README.md)
│   │
│   └── db/                    ← database schema and migration scripts
│       ├── 001_initial_schema.sql ← initial PostgreSQL schema (users, fx_rate_backups, sessions)
│       ├── 003_user_currencies.sql ← user_currencies table (configurable currencies per user)
│       └── database.md        ← database setup instructions
│
├── app-web/                    ← React SPA (TypeScript)
│   ├── main.tsx               ← ReactDOM entry, BrowserRouter
│   ├── App.tsx                ← top-level routes + context provider nesting
│   ├── index.css              ← global styles
│   ├── vite-env.d.ts
│   ├── components/            ← reusable UI components
│   │   ├── BudgetTrackerPanel.tsx ← History "Track budget" panel: verdict, Budget/Ends inputs (saved per user), burn-up chart
│   │   ├── BudgetBurnUpChart.tsx ← ECharts cumulative actual + one/two-pace forecast band, USD axis, budget/today/end markers
│   │   ├── ExpenseTable.tsx   <- expense card list; tap/click to expand full details inline; optional Repeat button pre-fills Add form; optional `highlightTokens` marks search words
│   │   ├── Highlight.tsx      ← renders text with search tokens wrapped in <mark class="search-highlight">
│   │   ├── Layout.tsx         ← app shell: topbar + footer + page slot; Setup badge
│   │   ├── LoadingBlock.tsx   ← spinner component
│   │   ├── MonthDetailsPanel.tsx ← generic { records, toIso, startDate, endDate } drill-down panel: avg/day + category-vs-prior-month breakdown (reusable beyond Home MTD)
│   │   ├── MtdSpendChart.tsx  ← ECharts line/area chart for MTD daily spend (Home dashboard)
│   │   ├── ProtectedRoute.tsx ← redirect to login if unauthenticated
│   │   ├── StatusBanner.tsx   ← error/success/info banner
│   │   ├── SharedConfigInvalidModal.tsx ← blocking modal shown when a guest's shared setup becomes invalid
│   │   ├── Setup{PathChooser,FreshPanel,ExistingPanel,ConfiguredPanel}.tsx ← one panel per Setup path
│   │   ├── Setup{ReportList,StructureGuide}.tsx, HeaderMismatchTable.tsx ← Setup validation feedback
│   │   ├── SheetStructureCard.tsx / SheetStructureRow.tsx ← sheet column management UI
│   │   ├── ColumnMappingSection.tsx, SharingSection.tsx ← Setup sub-sections (configured path)
│   │   ├── ConnectedSheetCard.tsx, GuestUnlinkBanner.tsx, DisplayPreferencesCard.tsx ← Setup cards
│   │   ├── EmptyStateCard.tsx ← shared "Welcome" / "No expenses yet" card (Home + empty History)
│   │   └── PermissionGatedAction.tsx ← link that becomes a disabled button + always-visible reason (view-only guests)
│   ├── constants/
│   │   ├── expenses.ts        ← fixed header names, header builder, limits, budget pace thresholds
│   │   └── feedback.ts        ← Google Forms feedback URL
│   ├── contexts/              ← React context providers (global state)
│   │   ├── AuthContext.tsx     ← authentication state + sign-in/sign-out
│   │   ├── ConfigContext.tsx   ← spreadsheet config state
│   │   └── DatasetContext.tsx  ← expense dataset loading, caching, surgical mutations
│   ├── hooks/                 ← feature state + handler hooks (no JSX)
│   │   ├── useSetupPath.ts     ← which Setup path is shown, synced to config load state
│   │   ├── useSpreadsheetSetup.ts ← connect/create spreadsheet flow + its banners
│   │   ├── useSheetStructure.ts ← add/rename/remove/reorder/hide sheet columns
│   │   ├── useColumnMapping.ts ← column mapping load/edit state
│   │   ├── useOnboardingTour.ts ← driver.js wrapper for the owner Setup tour (start/skip/complete, analytics, seen flag)
│   │   └── useSetupSharing.ts  ← owner share list + grant/update/revoke
│   ├── pages/                 ← route-level page components
│   │   ├── AddExpensePage.tsx  <- expense form with currency conversion; accepts repeat record via React Router location state
│   │   ├── AuthCallbackPage.tsx ← post-OAuth redirect handler
│   │   ├── HomePage.tsx       ← spending dashboard (TODAY / MTD / YTD)
│   │   ├── LoginPage.tsx      ← sign-in screen
│   │   ├── HistoryPage.tsx    <- unified history: recent records + collapsible filter panel (dates, amounts, category, people, comments, custom columns); Repeat navigates to /add with pre-filled state
│   │   └── SetupPage.tsx      ← Setup route shell: picks the active path panel (state lives in hooks/)
│   ├── services/              ← API client layer
│   │   ├── authApi.ts         ← /api/auth/* calls
│   │   ├── currency.ts        ← manual FX rate parsing + conversion
│   │   ├── googlePicker.ts    ← Google Picker API integration
│   │   ├── googleSheets.ts    ← /api/config + /api/expenses calls
│   │   ├── http.ts            ← fetch wrappers with typed error handling
│   │   ├── metricsCache.ts    ← localStorage metrics cache for Home dashboard (key: qe_metrics_{email})
│   │   ├── onboardingApi.ts   ← POST /api/onboarding/tour-seen
│   │   └── sharingApi.ts      ← /api/sharing/* calls (owner share management + guest reset)
│   ├── types/
│   │   └── expense.ts         ← all shared types and AppError class
│   └── utils/                 ← pure utility functions
│       ├── budgetTimeline.ts  ← burn-up timeline, overall/recent pace projections, daily→weekly switch; qe_budget_{email} storage helpers
│       ├── budgetVerdict.ts   ← pure verdict copy and normal/warning/alert severity
│       ├── currencyTotals.ts  ← raw number parsing (US/EU formats) + per-day dual-currency totals (refund-aware)
│       ├── dashboardStats.ts  ← TODAY / MTD / YTD aggregations, ISO normalizer, chart data
│       ├── date.ts            ← local date formatting + sheet date-format detection
│       ├── expenseTable.ts    ← expense card helpers: preview length, display amount, detail detection
│       ├── highlight.ts       ← pure search-keyword highlighting: split text by tokens, comment preview window around first match
│       ├── monthDetails.ts    ← average-per-day, prior-month range clamping, category breakdown/grouping for MonthDetailsPanel
│       ├── onboardingTour.ts  ← pure Setup tour steps (copy, targets, endings) + missing-target filtering
│       ├── search.ts          ← client-side expense filtering + `getSearchTextTokens` (words to highlight)
│       ├── setupColumns.ts    ← sheet column classification + type/config-mode labels
│       ├── setupStatus.ts     ← resolves Setup status banner state (loading/configured/needs-setup/invalid/load-error)
│       ├── spreadsheet.ts     ← header validation, row mapping, distinct values
│       ├── storage.ts         ← safe JSON localStorage helpers
│       └── validation.ts      ← expense draft validation, decimal parsing
│
└── tests/                     ← Vitest test files
    ├── client/                ← frontend tests (mirrors app-web/)
    │   ├── dashboard-stats.test.ts
    │   ├── metricsCache.test.ts
    │   ├── search.test.ts
    │   ├── spreadsheet.test.ts
    │   └── validation.test.ts
    └── server/                ← backend tests (mirrors app-server/)
        ├── server-validation.test.js
        └── store.test.js
```

---

## 4. Technology Stack

Dependency versions are declared in `package.json`, the source of truth for version ranges.

| Layer | Technology | Notes |
|---|---|---|
| Front-end framework | React 19 + TypeScript | SPA, client-side routing via react-router-dom v7 (`BrowserRouter` declarative mode; `navigate()` returns `void`) |
| Build tool | Vite 8 | Dev server on port 5173, proxies `/api` to backend |
| Test runner | Vitest 5 + jsdom | `npm test` runs `vitest run` |
| Charts | echarts | ECharts powers the MTD line/area chart and category pie chart; MTD actual data uses straight daily segments and remaining current-month days use a gray forecast region |
| Icons | lucide-react | |
| Onboarding tour | driver.js (MIT, ~5–7 KB gz, zero deps) | Owner-only Setup walkthrough wrapped by `app-web/hooks/useOnboardingTour.ts`; base `driver.css` imported in `main.tsx`, restyled via `.qe-tour-popover` tokens in `index.css` |
| Back-end runtime | Node.js 22, Express 4 | ES modules (`"type": "module"` in package.json) |
| Session management | express-session + connect-pg-simple | PostgreSQL-backed sessions |
| Data persistence | PostgreSQL (Supabase Free) | `users`, `fx_rate_backups`, `sessions` tables — see §7 |
| Database driver | pg (node-postgres) | Connection via `DATABASE_URL` env var |
| External API | Google Sheets API v4 | All CRUD on expense data |
| Authentication | Google OAuth 2.0 (Authorization Code + PKCE) | Server-side flow |
| Google Picker | Google Picker API | For spreadsheet selection in Setup |
| Deployment | Fly.io (Docker) | App container is otherwise stateless; a single 1GB volume is mounted at `/data/logs` for rotated log files only (see §11) |
| Landing page | Vanilla HTML/CSS/JS + nginx:alpine | Separate Fly.io app |
| Email | Resend (resend.com) | Transactional email for share/revoke notifications and error-alert/warning-digest emails; silently skipped if `RESEND_API_KEY` absent |
| Logging | winston + winston-daily-rotate-file | Console (JSON) + rotating combined/error log files, retention + size-cap sweep, admin-only in-app viewer |

### Runtime Version Baseline

- Development baseline: Node.js `22.12.0` (pinned in `.nvmrc`)
- Supported local range: `^22.12.0`
- Goal: keep test and build behavior consistent across Windows PowerShell and Command Prompt

---

## 5. Authentication & Session Flow

### 5.1 OAuth Flow (Server-Side)

```
Browser                          Express Backend               Google
  │                                    │                          │
  │  GET /api/auth/login               │                          │
  │───────────────────────────────────▶│                          │
  │  (generates PKCE pair + state,     │                          │
  │   stores in express-session)       │                          │
  │  302 Redirect ────────────────────────────────────────────────▶
  │                                    │   Google consent screen  │
  │  ◀────────────────────────────────────────────────────────────│
  │  GET /api/auth/callback?code=...   │                          │
  │───────────────────────────────────▶│                          │
  │                                    │  POST token exchange     │
  │                                    │─────────────────────────▶│
  │                                    │  { access_token,         │
  │                                    │    refresh_token }       │
  │                                    │◀─────────────────────────│
  │                                    │  GET userinfo            │
  │                                    │─────────────────────────▶│
  │                                    │  { email }               │
  │                                    │◀─────────────────────────│
  │                                    │                          │
  │  (stores tokens in PostgreSQL `users` table,                  │
  │   sets session.userEmail)          │                          │
  │  302 Redirect to /home             │                          │
  │◀───────────────────────────────────│                          │
```

### 5.2 Key Security Details

- **PKCE (S256):** Code verifier stored in server session, never exposed to the browser.
- **Tokens never sent to the browser:** Access tokens and refresh tokens are stored server-side in the PostgreSQL `users` table. The browser receives only an `httpOnly` session cookie.
- **CSRF protection:** All mutating requests require an `X-Requested-With: fetch` header, checked by middleware.
- **Token refresh:** `getAuthorizedAccessToken()` in `app-server/index.js` transparently refreshes expired access tokens using the stored refresh token before any Google API call.
- **Session cookie:** `httpOnly`, `sameSite: lax`, `secure` when HTTPS, 30-day expiry.

### 5.3 OAuth Scopes Requested

- `openid` — user identification
- `email` — retrieve user email
- `https://www.googleapis.com/auth/drive.file` — create files in Drive and access any file the user selects via the Google Picker

Google's consent screen lets the user leave `drive.file` unticked. The OAuth callback checks the granted `scope`: without it, a non-guest gets no session, no token is stored, and the login page explains what to tick. Guests are exempt (they use the owner's token). For existing sessions, Google's "insufficient authentication scopes" 403 becomes the `DRIVE_ACCESS_MISSING` error code (warning, no alert), and Setup shows a "Grant access" link.

### 5.4 Session Lifecycle

- `GET /api/auth/session` — front-end polls this on startup to check if a valid session exists.
- `POST /api/auth/logout` — destroys the express-session.
- Session data is stored in the `sessions` table in PostgreSQL, managed by `connect-pg-simple`. Expired sessions are pruned automatically every 15 minutes.

---

## 6. API Endpoints

All API routes are defined in `app-server/index.js`.

| Method | Path | Auth | Purpose |
|---|---|---|---|
| GET | `/api/health` | No | Health check (`{ ok: true }`) |
| GET | `/api/auth/login` | No | Initiate Google OAuth (redirect) |
| GET | `/api/auth/callback` | No | OAuth callback (token exchange → session) |
| GET | `/api/auth/session` | No | Check current session status. Authenticated responses include `onboardingTourSeen` (boolean, from `users.onboarding_tour_seen_at`). |
| POST | `/api/auth/logout` | No | Destroy session |
| GET | `/api/auth/picker-config` | Yes | Get access token + API key for Google Picker |
| GET | `/api/config` | Yes | Get user's configured spreadsheet. Includes `connectionOrigin` (`created` \| `existing` \| `unknown`) for owners, `null` for guests; `POST /api/config` and `POST /api/config/create-spreadsheet` return the same field. |
| POST | `/api/config` | Yes | Save/validate spreadsheet URL |
| DELETE | `/api/config` | Yes | Remove spreadsheet configuration |
| POST | `/api/config/create-spreadsheet` | Yes | Copy template spreadsheet into user's Drive. Response `config` carries `configMode`, `predefinedCategories` and mapping-aware validation, detected from the new sheet's Config tab (same as `POST /api/config`). |
| GET | `/api/config/mapping` | Yes | Get current column mapping, config mode, and detected columns |
| POST | `/api/config/mapping` | Yes | Save column mapping to Config sheet (requires `confirmed: true`) |
| GET | `/api/sheet/modifiedtime` | Yes | Fetch the Drive `modifiedTime` timestamp of the configured spreadsheet. Returns `{ modifiedTime: string \| null }` — `null` when the file is not accessible via `drive.file` scope (e.g. shared-setup guests). Used by `HomePage` to validate the `localStorage` metrics cache. |
| GET | `/api/expenses` | Yes | Load recent expense records (Phase 1). Response includes `loadPhase` (`"full"` or `"recent"`), `startRow`, `totalRows`, and `hasDateOrderIssue` (boolean — true when at least one date row is out of chronological order). When `loadPhase` is `"recent"`, the client fetches the historical remainder via `/api/expenses/history`. |
| GET | `/api/expenses/history` | Yes | Load historical records older than the recent window. Query param: `endRow` (integer, last sheet row of the historical range). Response includes `loadPhase: "full"`. |
| POST | `/api/expenses` | Yes | Add a new expense row (append or insert depending on date); returns `201` + `{ record: ExpenseRecord, insertMode: boolean }`. `insertMode: true` means the row was inserted mid-sheet at the correct chronological position. |
| PUT | `/api/expenses/:rowNumber` | Yes | Save an edited expense row. If the date change would break chronological order, the row is repositioned (insert at correct position then delete original); returns `200` + `{ record: ExpenseRecord, moveMode: boolean }`. `moveMode: true` means the row was moved — client performs a full dataset reload. |
| DELETE | `/api/expenses/last` | Yes | Delete the last expense row (with row-count conflict check) |
| GET | `/api/fx-backup` | Yes | Get the latest saved FX rate backup |
| GET | `/api/fx/rates` | Yes | Fetch live market exchange rates for one or more non-USD currency codes (`?currencies=PLN,EUR&date=YYYY-MM-DD`). Proxies `fawazahmed0/currency-api` via jsDelivr CDN with a Cloudflare Pages fallback host (free, key-less, daily rates); see [fx-rates.js](app-server/fx-rates.js). When the requested date has no published data yet (same-day lag, weekends, holidays), walks backward up to 5 days to the nearest available date. Returns `{ rates: { PLN: 4.03 }, date: "2026-06-25" }` where `date` is the actually-resolved date. On upstream failure (all hosts/dates exhausted) returns 503. |
| GET | `/api/currencies/available` | Yes | Get the currency dictionary (all supported codes + max limit) |
| GET | `/api/currencies` | Yes | Get the user's active currency codes |
| PUT | `/api/currencies` | Yes | Save user's currency selection and update sheet columns |
| PATCH | `/api/config/column-visibility` | Yes (owner) | Toggle visibility of a column on the Add Expense form (`{ field, hidden }`) |
| GET | `/api/sharing` | Yes (owner) | List all users shared with this owner |
| POST | `/api/sharing` | Yes (owner) | Add a user to the share list (`{ guestEmail, accessLevel }`) |
| PATCH | `/api/sharing/:guestEmail` | Yes (owner) | Update access level for a shared user |
| DELETE | `/api/sharing/:guestEmail` | Yes (owner) | Remove a user from the share list |
| POST | `/api/sharing/guest/reset` | Yes (guest) | Guest-initiated reset: detach from shared setup and clear to re-run Setup |
| POST | `/api/onboarding/tour-seen` | Yes (owner) | Mark the Setup onboarding tour as seen (`users.onboarding_tour_seen_at`, first timestamp kept). Returns `204`; idempotent. |
| GET | `/api/admin/metrics` | Yes (app admin) | Return a consistent usage-metrics snapshot (no-store) |
| GET | `/api/activity/envelope` | Yes (signed-in identity) | Issue a short-lived signed envelope for usage activity tracking; does not require spreadsheet setup |
| POST | `/api/activity` | Yes (signed-in identity) | Record deduplicated daily activity and session starts; does not require spreadsheet setup |
| GET | `/api/admin/logs/files` | Yes (app admin) | List rotated log files (name/size/mtime) from `LOG_DIR` |
| GET | `/api/admin/logs/tail` | Yes (app admin) | Tail/filter a whitelisted log file. Query params: `file` (must be a name returned by `/files`), `level`, `q` (substring search), `lines` (default 200, max 1000) |
| GET | `/logs` | Yes (app admin) | Serves the admin log viewer HTML page (`app-server/views/logs.html`) |
| GET | `/logs.js` | Yes (app admin) | Serves the admin log viewer's client script (`app-server/views/logs.js`) |

"Auth = Yes" means the `requireAuthenticatedUser` middleware is applied: it verifies the session cookie has a `userEmail`, retrieves the user record, resolves any shared setup reference (populating `req.configRecord`, `req.isGuest`, `req.accessLevel`), and attaches them to the request. "owner" routes additionally require `requireOwner` (403 for guests). Write expense routes additionally require `requireEditAccess` (403 for view-level guests). "app admin" routes additionally require `requireAppAdmin` (403 unless the signed-in user's email is listed in the `ADMIN_EMAIL` or `ALERT_EMAIL_TO` env var, comma/semicolon-separated) — a separate, app-wide admin gate distinct from spreadsheet ownership. Admin/activity identity authentication resolves the signed-in user without resolving shared setup, so the `/admin` route and activity endpoints do not require a configured spreadsheet. The metrics endpoint additionally requires `requireAppAdmin` (the signed-in email allow-list) and returns a read-only repeatable-read snapshot.

---

## 7. Data Model & Storage

### 7.1 PostgreSQL Database (Supabase Free)

The backend uses **PostgreSQL** (hosted on Supabase Free tier) for all server-side state. Schema scripts live in `app-server/db/`. The connection is managed via `app-server/db.js` using `pg.Pool` configured from the `DATABASE_URL` environment variable.

#### a) `users` Table

Stores authenticated user records: OAuth tokens, spreadsheet configuration, and activity timestamps.

| Column | Type | Constraints |
|---|---|---|
| `id` | BIGINT | PRIMARY KEY, GENERATED ALWAYS AS IDENTITY |
| `email` | TEXT | NOT NULL, UNIQUE |
| `access_token` | TEXT | NOT NULL |
| `access_token_expires_at` | BIGINT | NOT NULL |
| `refresh_token` | TEXT | |
| `spreadsheet_url` | TEXT | |
| `spreadsheet_id` | TEXT | |
| `last_authenticated_at` | BIGINT | NOT NULL |
| `last_activity_at` | BIGINT | NOT NULL |
| `first_signed_in_at` | TIMESTAMPTZ | NOT NULL |
| `connection_validated_at` | TIMESTAMPTZ | |
| `connection_origin` | TEXT | Nullable; CHECK IN (`created`, `existing`, `unknown`) |
| `connection_revision` | BIGINT | NOT NULL, DEFAULT 0 |
| `onboarding_tour_seen_at` | TIMESTAMPTZ | Nullable; set once when the owner finishes or skips the auto-started Setup tour (migration 015, no backfill) |
| `analytics_id` | TEXT | NOT NULL, UNIQUE; PostHog distinct ID = hex SHA-256 of the trimmed, lowercased email, set on insert by `updateUserRecord()` and never updated (migration 017, backfilled) |
| `created_at` | TIMESTAMPTZ | DEFAULT now() |
| `updated_at` | TIMESTAMPTZ | DEFAULT now() |

- `id` is the stable numeric primary key used by all relational ownership foreign keys. Email remains unique and is used for login and guest invitation lookup.
- Token-related BIGINT fields store epoch milliseconds (matching `Date.now()` in JavaScript).
- `created_at`/`updated_at` use TIMESTAMPTZ for operational observability.

#### b) `fx_rate_backups` Table

Stores FX rate conversion rates from expense submissions. One row per currency per submission (normalized from the previous JSONB approach). Used to pre-fill FX rates on the Add Expense form.

| Column | Type | Constraints |
|---|---|---|
| `id` | SERIAL | PRIMARY KEY |
| `user_id` | BIGINT | NOT NULL, FK → users(id) |
| `spreadsheet_id` | TEXT | |
| `expense_date` | DATE | NOT NULL |
| `currency_code` | VARCHAR(3) | NOT NULL, CHECK length = 3 |
| `fx_rate` | NUMERIC(12,6) | NOT NULL |
| `submitted_at` | TIMESTAMPTZ | NOT NULL |

- Index on `(user_id, spreadsheet_id, submitted_at DESC)` for efficient latest-backup lookup.
- A single backup submission with rates for any configured currencies creates one row per currency sharing the same `submitted_at` value.
- Currency amounts are not stored (they are not read back by the frontend).

#### c) `sessions` Table

Managed automatically by `connect-pg-simple`. Stores express-session data.

| Column | Type | Constraints |
|---|---|---|
| `sid` | VARCHAR | PRIMARY KEY |
| `sess` | JSON | NOT NULL |
| `expire` | TIMESTAMPTZ(6) | NOT NULL, indexed |

- Expired sessions are pruned automatically every 15 minutes by `connect-pg-simple`.

#### d) `user_currencies` Table

Stores each user's configurable (non-USD) currency selections with an audit trail.

| Column | Type | Constraints |
|---|---|---|
| `id` | SERIAL | PRIMARY KEY |
| `user_id` | BIGINT | NOT NULL, FK → users(id) |
| `currency_code` | VARCHAR(3) | NOT NULL |
| `added_at` | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| `removed_at` | TIMESTAMPTZ | NULL |

- Unique partial index on `(user_id, currency_code) WHERE removed_at IS NULL` prevents duplicates among active currencies.
- When a user removes a currency, `removed_at` is set (soft-delete). The column remains in the spreadsheet for historical data.
- On first load, if no records exist for a user, active currencies are auto-seeded from the sheet's existing header columns (legacy migration).

#### e) `user_custom_columns` Table

Stores custom column metadata for a user's spreadsheet setup.

| Column | Type | Constraints |
|---|---|---|
| `id` | SERIAL | PRIMARY KEY |
| `user_id` | BIGINT | NOT NULL, FK → users(id) |
| `column_name` | VARCHAR(30) | NOT NULL |
| `position` | SMALLINT | NOT NULL |
| `added_at` | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| `removed_at` | TIMESTAMPTZ | NULL |

- Unique partial index on `(user_id, lower(column_name)) WHERE removed_at IS NULL` prevents duplicate active columns.

#### f) `user_column_visibility` Table

Stores per-user, per-spreadsheet column visibility preferences for the Add Expense form. A row's presence means the column is hidden; absence means visible.

| Column | Type | Constraints |
|---|---|---|
| `id` | SERIAL | PRIMARY KEY |
| `user_id` | BIGINT | NOT NULL, FK → users(id) |
| `spreadsheet_id` | TEXT | NOT NULL |
| `canonical_field_name` | VARCHAR(30) | NOT NULL |
| `hidden_at` | TIMESTAMPTZ | NOT NULL, DEFAULT now() |

- Unique index on `(user_id, spreadsheet_id, canonical_field_name)` prevents duplicate entries.
- Keyed by canonical QE field name (e.g. `"Comment"`, `"PLN"`) so column renames via the Setup UI automatically migrate the preference via `renameVisibilityEntry()`.
- Only hideable columns may be toggled: `Date`, `USD`, and `Category` are never hidden (rejected at the API layer). `Spent By` and `Spent For` are mandatory fields but may still be hidden as a pair from the Add Expense form — both default to the signed-in user's email so validation still passes without visible input.
- Tail and Search always show all columns regardless of visibility preferences.

#### g) `setup_shares` Table

Stores sharing relationships between an owner user and their invited guests.

| Column | Type | Constraints |
|---|---|---|
| `id` | SERIAL | PRIMARY KEY |
| `owner_user_id` | BIGINT | NOT NULL, FK → users(id) ON DELETE CASCADE |
| `guest_email` | TEXT | NOT NULL |
| `access_level` | VARCHAR(4) | NOT NULL, CHECK IN ('view','edit') |
| `created_at` | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| `updated_at` | TIMESTAMPTZ | NOT NULL, DEFAULT now() |
| | | UNIQUE (owner_user_id, guest_email) |

- `guest_email` has no FK — an invited user may not have signed in yet.
- `ON DELETE CASCADE` on `owner_user_id` means all guest references are automatically removed when an owner is deleted.
- Index on `(guest_email)` for efficient per-request guest resolution.
- Access levels: `edit` — full read/write; `view` — read-only (History allowed; Add/Edit/Delete blocked at API and UI level).

#### h) Admin Usage and Connection Provenance

Migration 014 adds setup-validation fields to `users` and these operational tables in PostgreSQL:

| Table | Purpose |
|---|---|
| `setup_connection_provenance` | Per-user and spreadsheet-ID record of the first validated connection origin (`created`, `existing`, or `unknown`) and validation time. |
| `user_activity_days` | One row per user and UTC date with authenticated app activity. |
| `usage_session_days` | Aggregate session-start counts per UTC date; this is the durable source for lifetime and period session totals. |
| `browser_usage_sessions` | Current/recent browser session timestamps and a hash of the server-side auth-session ID. Browser identity is a random UUID in an HttpOnly, SameSite=Lax cookie; its raw authentication session ID is not stored here. |
| `usage_event_receipts` / `usage_ended_auth_sessions` | Short-lived event-deduplication receipts and logout tombstones, keyed to internal user/browser IDs and auth-session hashes. |
| `usage_tracking_coverage` / `usage_tracking_gaps` | Tracking start/heartbeat state and recorded intervals when collection was interrupted or unavailable. |

`users.first_signed_in_at` is backfilled from `created_at` because that is the only reliable historical sign-in evidence. Existing spreadsheet candidates are deliberately not promoted to validated connections: previous setup flows could persist a candidate before Google validation. A successful current validation records connection time and origin in `users` and the provenance table; `created`/`existing` reflect the setup choice, while unverifiable legacy origin is `unknown`. A shared guest is classified as shared setup when its owner has a validated connection. A saved connection is not proof of current Google access.

The Admin panel reports total and connected accounts, validated setup-origin categories, new sign-ins, distinct active users, and session starts (lifetime and by current/previous 30-day UTC period, with averages and comparisons). Connection adoption uses current saved records; new-sign-in counts use `first_signed_in_at` (historical values use `created_at` as an approximation). Activity/session tracking begins only when instrumentation runs: existing activity and session history is not backfilled. Active-user/session metrics are unavailable before tracking is observed and show observed counts for partial periods; comparisons and averages require complete coverage, with collection gaps exposed. Session starts are counted when activity begins a session, with activity less than 30 minutes apart continuing the same session.

These are operational usage/adoption records, not expense rows or event-by-event screen histories. Activity rows link to internal user IDs; browser/session identifiers are pseudonymous operational identifiers. The migration enables row-level security and revokes access from `PUBLIC`, `anon`, and `authenticated`; application access is through the server. Daily per-user activity is retained for 90 days, event receipts and logout tombstones for 24 hours, and inactive browser-session rows for 31 minutes. Aggregate session-day totals, connection provenance, coverage state, and recorded coverage gaps have no cleanup job and are retained indefinitely.

#### i) Analytics Outbox

Migration 016 adds `analytics_outbox` (`event_id` UUID PK, `event`, `distinct_id`, `properties` JSONB, `occurred_at`, `attempts`, `next_attempt_at`, `delivered_at`, `last_error`). It holds server-side PostHog events awaiting delivery; today only `user_signed_up`. `updateUserRecord()` inserts the row in the same SQL statement (data-modifying CTE) that inserts the account, so a signup row exists if and only if the account insert happened. Delivered rows are kept (no cleanup). RLS is enabled and access is revoked from `PUBLIC`, `anon`, and `authenticated`.

### 7.2 Expense Data — Google Spreadsheet

**Expense data is NOT stored in the backend.** It lives entirely in a Google Spreadsheet controlled by the user.

Required structure:
- Sheet name: `Expenses`
- Header row (dynamic order):

| Date | *[user-configured currencies]* | USD | Category | WhoSpent | ForWhom | Comment | PaymentChannel | Theme |
|---|---|---|---|---|---|---|---|---|

- Currency columns between Date and USD are user-configurable (up to 3 non-USD currencies from a dictionary of 25).
- New currency columns are inserted before USD via Sheets batchUpdate `insertDimension`. Removed currencies keep their columns in-place for historical data (never deleted).
- Auto-created if the sheet is empty on Setup.
- Legacy column order (USD/EUR swapped from original PLN/BYN/USD/EUR layout) is auto-migrated.
- Header validation occurs on Setup and before every Add and History load.
- Append uses Google Sheets API `values:append` with `INSERT_ROWS`.
- Load reads a dynamic column range `Expenses!A:{lastColumn}`, maps rows to `ExpenseRecord` objects with a `currencyAmounts` map.
- Dataset payload size is capped at **10 MB** (calculated as JSON byte size of all records). If exceeded, History is denied with an explanatory error message.

#### Config Sheet (Optional)

A second sheet named `Config` may exist in the same spreadsheet. It stores column mapping configuration in a simple key-value layout:

| Row | Column A | Column B |
|---|---|---|
| 1 | `schema_version` | `1` |
| 2 | `column_mapping` | JSON object mapping QE field names → user column names |

Example `column_mapping` value: `{"USD":"Amount","Spent By":"WhoSpent","Comment":"Notes"}`

#### Three Configuration Modes

The system detects the Config sheet state via `detectConfigSheet()` and operates in one of three modes:

| Mode | Condition | Behavior |
|---|---|---|
| `default` | No Config sheet exists | Standard header validation; columns must match QE field names directly |
| `config-driven` | Config sheet has valid `schema_version` = 1 and parseable `column_mapping` | Mapping is applied: user-facing column names in the sheet are translated to QE field names at read/write time |
| `config-invalid` | Config sheet exists but is malformed (missing version, bad JSON, etc.) | Setup UI warns the user; the mapping cannot be used until corrected |

### 7.3 Database Schema Management

Schema scripts are stored in `app-server/db/` as numbered SQL files (`001_initial_schema.sql`, etc.). Apply them in order against the target PostgreSQL instance. See `app-server/db/database.md` for setup instructions.

Current migrations:

| File | Purpose |
|---|---|
| `001_initial_schema.sql` | `users`, `fx_rate_backups`, `sessions` tables |
| `002_enable_rls_and_revoke_postgrest_access.sql` | RLS + PostgREST lockdown for initial tables |
| `003_user_currencies.sql` | `user_currencies` table |
| `004_rls_user_currencies.sql` | RLS policy for `user_currencies` |
| `005_user_custom_columns.sql` | Custom column support |
| `006_drop_column_config_tables.sql` | Cleanup of superseded config tables |
| `007_user_column_visibility.sql` | `user_column_visibility` table |
| `008_rls_user_column_visibility.sql` | RLS policy for `user_column_visibility` |
| `009_setup_shares.sql` | `setup_shares` table |
| `010_rls_setup_shares.sql` | RLS policy for `setup_shares` |
| `011_reset_hidden_comment.sql` | Remove hidden Comment entries |
| `012_numeric_user_ids.sql` | Re-key users and ownership foreign keys to numeric IDs |
| `013_setup_field_defaults.sql` | Add per-owner setup-field defaults, seeded from existing users and synchronized when the spreadsheet connection changes |
| `014_admin_usage_tracking.sql` | Add validated-connection provenance, usage/activity/session tracking, and tracking-coverage records |
| `015_onboarding_tour.sql` | Add nullable `users.onboarding_tour_seen_at` (no backfill) for the persisted Setup tour flag |
| `016_analytics_outbox.sql` | Add `analytics_outbox`, the durable queue for server-side PostHog events (`user_signed_up`); no backfill |
| `017_users_analytics_id.sql` | Add `users.analytics_id` (PostHog distinct ID, SHA-256 of normalized email), backfill, `NOT NULL` + unique index |

---

## 8. Front-End Architecture

### 8.1 State Management — React Context Providers

The SPA uses three nested context providers (wrapped in `App.tsx`):

```
<AuthProvider>          ← authentication state, sign-in/out methods
  <ConfigProvider>      ← spreadsheet config (loaded from backend on session init)
    <DatasetProvider>   ← expense dataset: load, cache, mutate, search filters
      <Routes>
```

- **AuthContext:** Checks `/api/auth/session` on mount. Exposes `status` (`initializing` | `signed_out` | `signed_in`), `session` (email + timestamps + `onboardingTourSeen`), `signIn()`, `signOut()`, `refreshSession()`, and `markOnboardingTourSeen()` (optimistically sets `session.onboardingTourSeen` and fire-and-forget calls `POST /api/onboarding/tour-seen`; failures are ignored).
- **ConfigContext:** Fetches `/api/config` when a session is present. Exposes the `SpreadsheetConfig` object and methods to save/clear/refresh. The config includes a `configMode` field (`"default"` | `"config-driven"` | `"config-invalid"`) indicating whether a column mapping is active. When `configMode` is `"config-invalid"`, a `configModeReason` string explains the problem. `hiddenColumns: string[]` lists canonical field names hidden from the Add Expense form; `toggleColumnVisibility(field, hidden)` updates this list optimistically with server sync and automatic revert on failure.
- **DatasetContext:** Manages the loaded expense dataset. Key behaviors:
  - `loadDataset()` — fetches from `/api/expenses` unless a valid cached snapshot exists. Called on Home page mount (when status is `idle`) as well as by the History page. Concurrent callers join the in-flight Promise instead of starting a duplicate request. A generation counter ensures stale Phase-2 results are discarded if a reload was triggered in the meantime.
  - Two-phase progressive load: Phase 1 (blocking) fetches the configurable recent window and sets `status = "ready"` — the UI becomes interactive. If the server returns `loadPhase: "recent"`, Phase 2 immediately fires a background call to `/api/expenses/history` to retrieve older records and merges them into the snapshot when complete. Phase 2 failures are silently swallowed (recent window remains available).
  - `isLoadingHistory` — boolean exposed in context; `true` while the Phase-2 background fetch is in progress. The History page displays a non-blocking info banner while this is `true`.
  - `invalidateDataset()` — marks the snapshot stale, forcing a full reload on the next History/Home visit. Reserved for error-recovery and future external-change detection scenarios.
  - `reloadDataset()` — explicit Reload button action, force-fetches regardless of cache.
  - `appendToDataset(record)` — called after a successful Add in append mode; appends the returned `ExpenseRecord` to the in-memory array and recomputes `distinctValues`. No full reload.
  - After a successful Add in insert mode (`insertMode: true` from the API), a full `reloadDataset()` is triggered instead of a surgical append — row numbers for shifted rows would otherwise be stale.
  - `updateInDataset(record)` — called after a successful Edit; replaces the matching record (by `rowNumber`) and recomputes `distinctValues`. No full reload.
  - `removeLastFromDataset()` — called after a successful Delete (last row); removes the last entry from the in-memory array and recomputes `distinctValues`. No full reload.
  - All three mutation methods are no-ops when the snapshot has not yet been loaded.
  - After any surgical mutation, `HomePage.tsx` recomputes all dashboard metrics via its `useMemo` hooks and rewrites the `localStorage` metrics cache (`qe_metrics_{email}`) immediately — no reload, no "Refreshing…" indicator.
  - `DatasetSnapshot.hasDateOrderIssue` — boolean set on every load by scanning the date column. When `true`, `Layout.tsx` renders a persistent red banner on all screens prompting the user to sort their sheet. The banner disappears automatically on the next clean reload.
  - Shared between Home and History pages (they reuse the same in-memory dataset).
  - Holds `searchFilters` state (`SearchFilters`: `comment`, `categories`, `dateFrom`, `dateTo`, `amountFrom`, `amountTo`, `spentBy`, `spentFor`, `customFields`) so History page filter values persist across navigation. Date bounds are ISO `yyyy-mm-dd` strings; filtering is inclusive and client-side. Once `DatasetSnapshot.loadPhase` is `"full"`, the filtered Results summary derives a USD total from all matches (including matches outside the 100-record render cap); while Phase 2 is active it shows `Calculating…` instead of a partial total.

### 8.2 Routing

| Path | Component | Protected | Description |
|---|---|---|---|
| `/` | `LoginPage` | No | Sign-in screen (redirects to `/home` if already authenticated) |
| `/auth/callback` | `AuthCallbackPage` | No | Post-OAuth redirect (immediately navigates to `/home`) |
| `/home` | `HomePage` | Yes | Spending dashboard (TODAY / MTD / YTD metric cards + mini chart) |
| `/setup` | `SetupPage` | Yes | Spreadsheet configuration + Google Picker |
| `/add` | `AddExpensePage` | Yes | New expense form |
| `/tail` | — | — | Legacy route — redirects to `/home` |
| `/search` | — | — | Legacy route — redirects to `/home` |
| `/history` | `HistoryPage` | Yes | Recent records + optional filtering (dates, comment, category, amount, people, custom columns), with full-match USD totals after complete history loads; optional "Track budget" burn-up panel for filtered results; Repeat button pre-fills `/add` via Router state |

`ProtectedRoute` wraps all "Yes" routes — redirects to `/` if `auth.session` is null.

### 8.3 Service Layer

Frontend services in `app-web/services/` are thin wrappers around `fetch`:

- **`http.ts`** — `requestJson<T>()` and `requestNoContent()`: attach credentials, `X-Requested-With` header, parse errors into typed `AppError`.
- **`authApi.ts`** — session check, login redirect, logout.
- **`googleSheets.ts`** — config CRUD, expense load/append, FX rate backup, column visibility toggle.
- **`googlePicker.ts`** — loads Google Picker script, opens file picker dialog.
- **`currency.ts`** — manual FX rate parsing and USD conversion logic.
- **`metricsCache.ts`** — `localStorage` cache for Home dashboard metrics (`qe_metrics_{email}`). Stores pre-computed `TodayStats`, `PeriodStats` (MTD/YTD/Rolling12M), chart daily amounts, `sheetLastModifiedTime`, and a `ytdForecast` (now including a `deviation` field comparing the forecast to last year's actual full-year total, same shape as the other `PeriodStats.deviation` fields). Entries are **not** expired at midnight — `load()` returns cross-day entries so `HomePage` can render them immediately while refreshing; only a `spreadsheetId` mismatch or a failed sanitize evicts. Cleared on sign-out and config clear; entries also carry a `schemaVersion` (currently `10`) and are discarded as a cache miss on mismatch, safely invalidating stale shapes without a migration.
- **`sharingApi.ts`** — `/api/sharing/*` calls: list/add/update/remove shared users (owner); guest reset.
- **`onboardingApi.ts`** — `markTourSeen()` → `POST /api/onboarding/tour-seen` (called fire-and-forget by `AuthContext.markOnboardingTourSeen()`).
- **`analytics.ts`** — PostHog wrapper: `initAnalytics()`, `identifyUser()`, `resetUser()`, `trackEvent()`. See §8.5.

### 8.5 Product Analytics (PostHog)

- **Provider:** PostHog Cloud (US, free tier), one project shared by the app and the landing page.
- **Key delivery:** the `phc_` project key is the Fly.io secret `VITE_POSTHOG_KEY` on both Fly apps, read at runtime — never committed and not baked into the Vite build. Express injects `<meta name="posthog-key">` into `index.html` (`injectPosthogKey()` in `app-server/utils.js`); the landing page's nginx replaces the `__POSTHOG_KEY__` placeholder via `sub_filter`. In local dev, `VITE_POSTHOG_KEY` in `.env` is used as a fallback (leave blank to keep dev traffic out). Missing or non-`phc_` keys disable analytics; all wrapper functions become no-ops.
- **App config:** `autocapture: false`, `capture_pageview: "history_change"` (SPA route changes; only fires when the pathname changes), `capture_pageleave: true`, `cross_subdomain_cookie: true`, `cookieWinsOnConflict: true`.
- **Path prefixing:** a `before_send` hook (app: `prefixPathWithHost()` in `analytics.ts`; landing: inline in `landing/index.html`) rewrites `$pathname` to `<$host><path>` on `$pageview`/`$pageleave`, so PostHog Paths shows `q-expense.com/` vs `app.q-expense.com/home`. `$host` and `$current_url` are unchanged; events before this change keep bare paths. Insights filtering on a bare path must use the prefixed form.
- **Identity:** `identify()` uses the SHA-256 hex of the lowercased, trimmed email — the raw email is never sent. Identification completes before `AuthContext` publishes a signed-in session. `reset()` on sign-out invalidates pending identification. Analytics initialization/capture/storage failures do not fail authentication or expense/setup operations.
- **Custom events:** `sign_in`, `sign_in_completed`, `user_signed_up` (server-side only, §8.6.3), `sign_out`, `setup_path_selected`, `setup_completed`, `setup_failed`, `setup_saved`, `setup_created`, `currency_added`, `column_added`, `expense_added`, `expense_added_close`, `expense_edited`, `search_performed`. Acquisition/onboarding semantics and manual reporting setup are specified in §8.6.
- **Landing:** loads `array.js` from `us-assets.i.posthog.com`; pageview + pageleave + click autocapture on links/buttons. CTAs carry `data-ph-capture-attribute-cta` (`header`/`hero`/`bottom`). `cross_subdomain_cookie: true` shares the anonymous ID between `q-expense.com` and `app.q-expense.com`; `cookieWinsOnConflict: true` prefers shared cookie identity over stale per-origin local storage on both sites.
- **CSP:** `scriptSrc` allows `https://us-assets.i.posthog.com`; `connectSrc` allows `https://us.i.posthog.com` and `https://us-assets.i.posthog.com`.
- **SDK updates:** `.github/dependabot.yml` opens a monthly grouped PR for `posthog-js`/`@posthog/*`.

### 8.6 User Acquisition, Onboarding & Retention Tracking

Application implementation scope (2026-11-12; implemented in code, production verification pending deployment):

1. Preserve external `utm_source` tags and the shared landing/app PostHog cookie; do not tag internal landing-to-app links or add manual UTM forwarding without evidence of a continuity failure.
2. Detect new accounts atomically during the PostgreSQL user upsert and queue `user_signed_up` in the same statement (server-side outbox, §8.6.3). Carry a stable authentication event ID through the authenticated session response; identify before emitting `sign_in_completed` from the browser, with retry-safe event IDs. Existing accounts must not become signups on deployment.
3. Capture explicit `setup_path_selected` choices, successful `setup_completed` results, and safely classified `setup_failed` results with `method = new_sheet | existing_sheet`. Preserve legacy events and exclude automatic config restoration from these events.
4. Reuse successful `expense_added` events for activation and retention. Expose owner/guest context without sending raw emails, spreadsheet identifiers, or expense contents.
5. Test authentication failure, concurrency, refresh/reload deduplication, identity ordering, setup branches, guests, disabled analytics, and analytics failures; run the test suite and production build.
6. Document actual application/config behavior and the production verification procedure here. Dashboard creation and internal-user report exclusions are manual PostHog actions after deployment, not part of this implementation.

#### 8.6.1 External URLs & First-Touch Attribution

Published external links lead to the landing page with a consistent lowercase `utm_source`, for example `https://q-expense.com/?utm_source=producthunt`. Supported naming examples are `github`, `producthunt`, `tinylaunch`, and `linkedin`; use the values actually published when configuring reports. `utm_medium`, `utm_campaign`, and `utm_content` are optional refinements, not required for source tracking. Landing-to-app CTAs remain untagged: landing is a journey step, not an acquisition source.

Both sites must receive the same `VITE_POSTHOG_KEY` in the same PostHog project (delivery described in §8.5); the app server also reads it for server-side signup events. No new secret or dependency is required (migration 016 is required for the signup outbox; no manual UTM forwarding). Deploy both the main app and landing because both cookie configurations changed; their existing Fly workflows deploy them separately.

PostHog captures UTMs/referrers on entry and persists initial attribution. Shared cookies carry anonymous identity/initial attribution from `q-expense.com` to `app.q-expense.com`; app identification joins the anonymous journey to the hashed account identity. Use person property `$initial_utm_source` for original discovery among identified users, not the current referrer (which may be the landing page or Google). An untagged first visit may have no initial UTM; inspect `$initial_referring_domain` as a fallback without overwriting discovery with a later campaign.

Web Analytics channel customization only groups sources into channel labels, generally using session entry data. It does not create funnel events, replace first-touch account attribution, or measure retention. For anonymous landing drop-offs, use event-level source breakdowns and keep missing values visible; initial person-property breakdowns need not cover visitors who never identify. Funnel "First touchpoint" on event `utm_source` means first within that funnel, not necessarily lifetime discovery.

#### 8.6.2 Application Event Contract

| Event | Trigger | Properties / interpretation |
|---|---|---|
| `$pageview` | Landing load or app navigation | Use unmodified `$host` for per-step host filters; `$pathname` is host-prefixed (§8.5). |
| `sign_in` | User starts Google authentication | Existing login-click event; never treat it as successful acquisition. |
| `sign_in_completed` | Successful OAuth callback followed by authenticated app initialization | Existing and new accounts; `account_type = owner | guest`, `access_level = edit | view`. |
| `user_signed_up` | **Server-side.** Queued in the same SQL statement that inserts the account during the OAuth callback; delivered by `app-server/analytics.js` | Acquisition milestone; sent once per new account with `distinct_id` = the same email hash the browser identifies with, `occurred_at` = the login timestamp, and a stable event UUID. Existing accounts are never backfilled. Carries no `account_type`/`access_level` (read them from person properties set by `identify`) and no `$host`/`$pageview` context. |
| `setup_path_selected` | Explicit chooser click in `SetupPage` | `method = new_sheet | existing_sheet`; changing choice records another selection. Automatic restoration, back navigation, and config repair navigation are not chooser selections. |
| `setup_completed` | Server-confirmed create/connect result in `useSpreadsheetSetup` | Same `method`. Successful mapping retries or later reconnections may emit again; use funnels/unique users for onboarding, not raw event totals. Legacy `setup_created`/`setup_saved` are preserved. |
| `setup_failed` | Failed create, picker, or connection attempt | Same `method`, `stage = create | picker | connect`, and `error_kind` from `AppError.kind`, or `unexpected`. Picker cancellation is not a failure. No raw error messages are captured. |
| `expense_added` | Successful app expense submission | Existing event retained for first tracked expense and later retention; not emitted for editing. Do not combine with `expense_added_close`, which is an additional event for some saves. |
| `onboarding_tour_started` | Setup tour begins (`useOnboardingTour`) | `trigger = auto | replay`, `path = new_sheet | existing_sheet`, `total_steps` (steps whose target is on screen). |
| `onboarding_tour_step_viewed` | Each tour step is highlighted | `step_id = currencies | spent-fields-visibility | custom-columns | sharing | add-nav`, 1-based `step_index`, `total_steps`. |
| `onboarding_tour_skipped` | Tour closed via Skip tour, ×, or Esc | `step_id` and 1-based `step_index` of the step the user left. |
| `onboarding_tour_completed` | Final step finished (Add my first expense / Done) | `trigger`, `path`. |

On each authenticated session load, `identifyUser(email, session)` identifies with the existing normalized-email hash, sets `account_type` and `access_level` person properties, and registers the same values for subsequent app events. These describe the current session and can change over time. Filter `account_type = owner` on the **signup step** of the owner-onboarding funnel to scope signup-time role; do not globally require setup from guests. Read-only guests are not expected to submit expenses. No new custom payload includes raw emails, owner emails, spreadsheet identifiers, amounts, comments, tokens, or arbitrary error text. SDK-standard metadata such as page URLs remains enabled as before.

#### 8.6.3 Authentication Identity & Retry Handling

`updateUserRecord()` returns `isNewUser` from PostgreSQL's `INSERT ... ON CONFLICT ... RETURNING (xmax = 0) AS inserted`, not from a racy pre-insert lookup. Only the successful account insertion counts as new. Existing first-sign-in timestamps remain operational history; they are not replayed as analytics signups.

After successful session regeneration, the OAuth callback stores `authentication = { id, timestamp }` in the server session (and, for a new account, triggers an immediate outbox delivery attempt). The ID is a random event UUID, not the session cookie or authentication credentials. `GET /api/auth/session` returns this metadata (null for legacy sessions), unchanged across refreshes. `authApi` passes it through the optional `AuthSession.authentication` contract. Failed/cancelled OAuth or session regeneration does not create completion metadata for that attempt.

**Server-side signup delivery.** `user_signed_up` is not emitted by the browser, so ad blockers, closed tabs, or an app that never finishes loading cannot lose it. `app-server/analytics.js` leases due `analytics_outbox` rows (`FOR UPDATE SKIP LOCKED`, lease = `next_attempt_at` pushed 5 minutes ahead), POSTs them to `https://us.i.posthog.com/batch/` with the runtime `VITE_POSTHOG_KEY` (no new secret or dependency) and marks them delivered. Failures set `last_error`, back off exponentially (1 min doubling, capped at 64 min) and are logged as `analytics_delivery_failed` warnings; rows are retried indefinitely and the stable `event_id` is sent as the PostHog event `uuid`, so resends are deduplicated. Delivery runs fire-and-forget right after a signup, at startup, and every 60 s; it never delays login. When the key is missing or not `phc_`, nothing is queued or sent. Server events carry `$lib = quick-expense-server`.

The analytics wrapper waits for hashing/identification, captures the successful-login event with the SDK's `uuid` and stable `timestamp` capture options, then retains a receipt in memory and `localStorage` key `qe_analytics_auth`. The receipt contains only the hashed identity and login event ID. It suppresses repeated checks and reloads after SDK acceptance, not after confirmed delivery. A rejected/disabled capture is retried on a subsequent session refresh; denied storage falls back to memory. Simultaneous tabs or cleared storage may still resubmit the same UUID/timestamp; ingestion deduplication is best-effort. Network blockers/quota limits can still lose the browser-side events, and the application never waits for a PostHog network acknowledgment.

Logout invalidates in-flight hashing and pending session refreshes. Startup replay in React StrictMode discards superseded session responses. No client-side first-visit flag decides whether an account is new. If a session cannot be established after insertion, the signup event is still delivered (it is queued with the account), and a later login treats the account as existing. Attribution to the landing visit depends on the browser identifying the same hash; if it never does, the signup is unattributed.

#### 8.6.4 Manual PostHog Configuration After Deployment

These are recommended future settings, **not automatically provisioned or verified by application deployment**:

1. Verify new events/properties under Activity after the production smoke test; missing historical events cannot be reconstructed. Record the actual deployment/measurement start date rather than using the implementation date above as the production launch date.
2. Locate the maintainer's identified person via known recent activity (raw email lookup will not work), create an `Internal users` cohort containing only that person and explicit test accounts, and exclude it from each saved insight. Family users remain included. This is report filtering, not collection opt-out; unrelated anonymous/incognito visits cannot be excluded until linked to a known identity. No `ADMIN_EMAIL`-based tracking exclusion is implemented.
3. Create a blank `Acquisition & Activation` dashboard. Save a sequential unique-user funnel: landing `$pageview` (`$host = q-expense.com`) -> app `$pageview` (`$host = app.q-expense.com`) -> `sign_in` -> `user_signed_up`. Start with a 7-day conversion window and a 30-day reporting range; host filters belong on their individual steps, not globally.
4. Save `user_signed_up` -> `expense_added` for all signup roles. Save owner onboarding separately: owner signup -> `setup_path_selected` -> `setup_completed` -> `expense_added`. Compare the two methods with separate selection -> completion -> expense funnels, filtering both setup steps by method. Users who switch paths may belong to both branch reports.
5. Break down identified signup/activation reports by person `$initial_utm_source`. Keep an unbroken-down acquisition funnel as a totals check and an event-UTM breakdown for anonymous entry sources. Retain unattributed values instead of dropping them.
6. Create weekly Retention: start `user_signed_up`, return `expense_added`, unique users, first-ever start occurrence, returning criterion `On`. Duplicate with first-ever `expense_added` as start for activated-user retention. Review the first and second subsequent weeks, ignoring incomplete periods. First tracked expense is not necessarily the user's first historical spreadsheet expense.
7. **Onboarding tour (carry-over action item after the tour ships):** save a sequential unique-user funnel `setup_completed` -> `onboarding_tour_started` -> `onboarding_tour_completed`, broken down by event property `path`. Save a Trends insight of `onboarding_tour_skipped` (total count) broken down by `step_id` to find the step where most users quit. Add both insights to the `Acquisition & Activation` dashboard and apply the `Internal users` exclusion. Optionally filter `trigger = auto` to separate first-run behavior from replays.

The free analytics allowance is sufficient to enable these standard insights within usage limits; monitor the project's Billing page. Retention and acquisition charts need different time ranges, so initially leave dashboard date overrides unset. Reporting date boundaries/conversion windows and incomplete cohorts can make recent conversions appear missing. Channel customization is optional and separate from these reports.

#### 8.6.5 Verification & Limits

Automated coverage lives in `tests/server/store.test.js`, `tests/server/analytics.test.js`, `tests/server/index.test.js`, `tests/client/analytics.test.ts`, `tests/client/AuthContext.test.tsx`, `tests/client/useSpreadsheetSetup.test.tsx`, and the existing Setup page tests. Analytics tests execute the landing initialization snippet with a mocked SDK to verify matching cookie settings and untagged internal CTAs. Required gates: `npm test` and `npm run build`.

After deploying **both** sites, use a fresh browser profile with tracking allowed and a genuinely new test account. Open a tagged landing URL, follow an untagged app CTA, finish Google authentication, select/setup a spreadsheet, and save an expense. Confirm one identified timeline links the landing and app, retains the original source, and contains one signup with the expected method events. Reload/refresh without repeating login: no extra auth completion/signup should be captured. Log in again: login completion only. Test both setup methods, cancellation, a returning account, and a shared-setup guest; then exclude test accounts from reports.

Ad blockers, denied consent/storage, very fast navigation before the asynchronous landing SDK loads, different devices/browsers before identification, and cleared cookies can break anonymous continuity. First-touch attribution cannot be guaranteed or reconstructed for those gaps. Local tests verify application behavior, not production cookie scope, actual Fly secrets, OAuth redirects, ingestion, or dashboard configuration. No new consent policy or collection opt-out mechanism is introduced; keep collection consistent with the site's privacy/consent requirements.

### 8.4 Key Front-End Conventions

- **TypeScript strict mode** with `moduleResolution: Bundler`.
- Types are centralized in `app-web/types/expense.ts` — includes `ExpenseDraft`, `ExpenseRecord`, `SpreadsheetConfig`, `CurrencyDictionary`, `AuthSession`, `SearchFilters`, `DatasetSnapshot`, `AppError`.
- Constants (fixed header names, `buildExpenseHeaders()`, limits) are in `app-web/constants/expenses.ts`.
- Pure utility functions are in `app-web/utils/` — validation, search filtering, spreadsheet helpers, date formatting.
- No CSS framework — global styles in `app-web/index.css`.
- Icons via `lucide-react`.

---

## 9. Landing Page (Separate Application)

The `landing/` directory is a **completely independent static site** — no build step, no shared dependencies with the main app.

- **Technology:** Single `index.html` with embedded CSS and inline JavaScript.
- **i18n:** Vanilla JS runtime (`lang/i18n.js`) uses language bundles (`lang/en.js`, `lang/es.js`, `lang/ru.js`) preloaded via `<script>` tags; keys missing from a bundle fall back to English. Language resolution on every load: manual choice (`localStorage` `qe-lang-manual`) → first supported base language in `navigator.languages` (e.g. `ru-RU` → `ru`; no geolocation/IP) → English. The detected result is re-computed and stored under `qe-lang-auto` on each load, so newly added languages are picked up; the legacy `qe-lang` key is ignored. The switcher is an accessible dropdown (`role="listbox"`) showing only the active language flag + native name. Storage failures degrade to in-memory switching. The static English text in `index.html` must equal `lang/en.js` (the master) so the runtime swap is invisible to English visitors; a test enforces this. Tests: `tests/client/landing-i18n.test.ts`.
- **Deployment:** Served by `nginx:alpine` Docker image. Deployed to Fly.io as `q-expense-landing` (Frankfurt region), separate from the main app.
- **Purpose:** Marketing/informational page describing the product. Contains CTA links that point to the main application URL for sign-in.

---

## 10. Build, Dev & Test

### Scripts (`package.json`)

| Command | What it does |
|---|---|
| `npm run dev` | Starts backend (`node app-server/index.js`) and Vite dev server concurrently |
| `npm run dev:client` | Vite dev server only (port 5173) |
| `npm run dev:server` | Express backend only (port 3001) |
| `npm run build` | `tsc -b && vite build` → outputs to `dist/` |
| `npm test` | `vitest run` (search, validation, spreadsheet, store tests) |

### Development Proxy

In development, Vite proxies all `/api` requests to `http://localhost:3001` (configured in `vite.config.ts`). This avoids CORS issues and mirrors the production single-origin setup.

### Required Environment Variables

| Variable | Purpose |
|---|---|
| `GOOGLE_CLIENT_ID` | Google OAuth client ID |
| `GOOGLE_CLIENT_SECRET` | Google OAuth client secret |
| `GOOGLE_REDIRECT_URI` | OAuth callback URL (e.g. `http://localhost:3001/api/auth/callback`) |
| `GOOGLE_API_KEY` | API key for Google Picker |
| `FRONTEND_BASE_URL` | Base URL where the SPA is served (e.g. `http://localhost:5173`) |
| `SESSION_SECRET` | Secret for express-session cookie signing |
| `DATABASE_URL` | PostgreSQL connection string (e.g. `postgresql://user:pass@host:5432/db`) |
| `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` | PEM private key for the service account in `app-server/config/service-account.json`, used to copy the template sheet. Validated at startup (`getServiceAccountPrivateKey`): literal `\n`, wrapping quotes, and collapsed newlines are normalized; an unparseable key logs `startup_invalid_service_account_key` (alert email) and exits. |
| `EXPENSE_RECENT_MONTHS` | *(Optional)* Number of months of recent expense data loaded in Phase 1. Default: `24`. Older records are fetched in the background after the UI is ready. |
| `RESEND_API_KEY` | *(Optional)* Resend API key for transactional email. If absent, email notifications are silently skipped (app runs normally). |
| `EMAIL_FROM` | *(Optional)* Sender address for email notifications (e.g. `noreply@send.q-expense.com`). Required when `RESEND_API_KEY` is set. |
| `ADMIN_EMAIL` | *(Optional)* Email(s) allowed to access `/admin`, `/logs`, and the `/api/admin/*` routes (`requireAppAdmin`). Comma/semicolon-separated; combined with `ALERT_EMAIL_TO` into a single allow-list. Admin routes 403 when the signed-in user's email is in neither. |
| `ALERT_EMAIL_TO` | *(Optional)* Comma/semicolon-separated recipient list for error-alert and warning-digest emails. Alert emails are skipped when unset. |
| `LOG_DIR` | *(Optional)* Directory for rotated log files. Defaults to a repo-relative `logs/` folder; set to `/data/logs` in production (mounted volume). |
| `LOG_RETENTION_DAYS` | *(Optional)* Days to retain rotated log files. Default: `15`. |
| `LOG_MAX_TOTAL_MB` | *(Optional)* Total log directory size cap in MB; oldest files are swept on each rotation once exceeded. Default: `50`. |
| `ALERT_ERROR_THROTTLE_MS` | *(Optional)* Minimum time between error-alert emails, in milliseconds. Default: `300000` (5 min). |
| `ALERT_WARNING_DIGEST_INTERVAL_HOURS` | *(Optional)* How often the warning-digest email is sent (only if warnings occurred). Default: `24`. |
| `ALERT_EMAIL_SUBJECT_PREFIX` | *(Optional)* Subject line prefix for alert emails. Default: `[QuickExpense Alert]`. |
| `VITE_POSTHOG_KEY` | *(Optional)* PostHog project key (`phc_…`). Read at runtime in production (Fly secret on both apps); used as a build-time fallback in local dev. Analytics disabled when blank. See §8.5. |

The backend validates all required env vars at startup and fails fast if any are missing. `EXPENSE_RECENT_MONTHS`, `RESEND_API_KEY`, `EMAIL_FROM`, and the logging/alerting vars above are optional; missing values generate a startup warning (or silently disable the feature) but do not fail the process.

---

## 11. Deployment

### Logging Context

Every Winston log entry receives `requestId` from the request context, plus numeric `userId`. Anonymous and unauthenticated entries use `userId: 0`. Shared-setup requests also receive `ownerUserId` for the configured setup owner; the field is omitted when the acting user owns their own setup. The same fields are included in error alerts and warning-digest samples. Email remains available for authentication and API response contracts, but is not used as a log identity.

Warn and error entries additionally receive the request's `method`, `path` (never the query string, so OAuth codes are not logged), `clientIp` (`Fly-Client-IP`, falling back to `req.ip`) and `userAgent` (each truncated to 200 chars). Route errors logged via `logRouteError` also carry `errorType` (e.g. `URIError`) and, for the final error handler, the response `statusCode`.

### Error Handling & Alerts

- **Scanner probes:** `createBlockedPathGuard` (`app-server/blocked-paths.js`) runs right after the request-context middleware, before static files, sessions and body parsing. Paths matching `BLOCKED_PATH_PATTERNS` (secret dotfiles like `.env`/`.git` incl. encoded and double-encoded dots, `.php`/backup extensions, CMS/admin panels) get a plain `404` and an `info`-level `blocked_path` log entry (no alert, not in the digest). Extend the array to block new probes; the module is server-only and never bundled or served, so clients cannot read the list.
- **Final error handler:** `createErrorHandler` (`app-server/resilience.js`). Malformed client input — Express URI-decoding `URIError`s and body-parser errors marked `expose` (bad JSON, oversized body) — gets its 4xx status and a `warn`-level `client_request_error` entry (warning digest, no alert email). Other 4xx-carrying errors (e.g. Google API 403) are treated as server failures. Everything else is logged as `unhandled_request_error` (error alert) and answered with `503` JSON under `/api/` or `500` text otherwise.
- **Alert emails:** subject `Error: <event> — <METHOD> <path> (<errorType>)`; body shows error type + detail, request line with status, request ID, user ID (`anonymous (not signed in)` for `0`), client IP, user agent and stack. Error alerts are throttled by `ALERT_ERROR_THROTTLE_MS`; the next alert reports how many errors were suppressed in between.

### Main App (`q-expense-app`)

- **Dockerfile:** Multi-stage: install all deps → `npm run build` → prune to production deps → run `node app-server/index.js`.
- **Fly.io config (`fly.toml`):**
  - Region: `fra` (Frankfurt)
  - A single 1GB volume (`qe_logs`) is mounted at `/data/logs` — the sole exception to the otherwise-stateless container; it holds rotated log files only (`LOG_DIR=/data/logs`). All other state remains in the PostgreSQL database (Supabase).
  - Single shared-cpu-1x VM (256 MB), always running (`auto_stop_machines = off`, `min_machines_running = 1`).
  - Forces HTTPS.
  - `NODE_ENV=production`, `PORT=3001`, plus the `LOG_*`/`ALERT_*` env vars (see §10).
  - `DATABASE_URL`, `ADMIN_EMAIL`, `ALERT_EMAIL_TO`, and `VITE_POSTHOG_KEY` set as Fly.io secrets.

### Admin Log Viewer

- `app-server/views/logs.html` (served at `GET /logs`) is a standalone vanilla-JS/CSS page (no React/build dependency), kept outside `public/`/`dist/` so it is never served as a static asset — it's only reachable via the guarded Express route below. Its client script (`logs.js`) is served at `GET /logs.js`.
- It calls `GET /api/admin/logs/files` and `GET /api/admin/logs/tail` to tail rotated log files with a severity filter and substring search.
- `/logs`, `/logs.js`, and both API routes require `requireAuthenticatedUser` + `requireAppAdmin` (email must be listed in `ADMIN_EMAIL` or `ALERT_EMAIL_TO`); the API routes additionally have a dedicated `express-rate-limit` limiter as defense in depth.
- The tail route validates the requested `file` against the list returned by the files route (whitelist check) to block path traversal — no arbitrary filesystem reads are possible.

### Admin Usage Panel

- `/admin` is a protected React route; `/api/admin/metrics` requires signed-in identity plus `requireAppAdmin`. The identity guard does not resolve a spreadsheet setup, so allow-listed administrators can use the panel before setting up a sheet.
- The endpoint returns one PostgreSQL read-only `REPEATABLE READ` snapshot and disables HTTP caching. It reports account/setup adoption, sign-ins, daily active users, sessions and collection coverage; it does not expose expense rows.
- Activity collection uses a random browser UUID cookie and records user/day activity and aggregate session starts. Per-user daily activity is kept for 90 days; event receipts and logout tombstones for 24 hours; aggregate session totals remain indefinitely. Tracking history starts with instrumentation activation, and gaps or incomplete periods are shown rather than presented as complete.

### Landing Page (`q-expense-landing`)

- **Dockerfile:** Copies `index.html`, `lang/`, and images into nginx default content directory, and `nginx/default.conf.template` into `/etc/nginx/templates/` (rendered by the nginx image's `envsubst` step at startup).
- **Fly.io config:** Region `fra`, auto-stop on idle (zero cost when no traffic), no persistent storage needed. `VITE_POSTHOG_KEY` set as a Fly.io secret (see §8.5).

---

## 12. Key Design Decisions & Constraints (v1)

1. **PostgreSQL via Supabase Free** — user records, FX rate backups, sessions, setup-validation provenance, and operational usage/activity aggregates are stored in a managed PostgreSQL database. These records are distinct from expense rows, which remain in Google Sheets only (see decision 2). The app container is otherwise stateless, with one narrow exception: a 1GB Fly.io volume mounted at `/data/logs` holds rotated application log files (see §11).
2. **Expense data in Google Sheets only** — the app is a thin client over Google Sheets API. No expense data is cached or stored server-side.
3. **Client-side search** — the full dataset is loaded into the browser. Capped at 10 MB JSON payload.
4. **Edit of existing records** — supported via `PUT /api/expenses/:rowNumber`. Returns `{ record, moveMode }`. When the date change keeps the row in chronological order, an in-place cell update is performed (`moveMode: false`). When the date change would break order, `moveExpenseRow` calls the existing `addExpenseRow` (insert/append decision fully reused), then deletes the original row (`moveMode: true`). The client performs a full dataset reload on `moveMode: true`, identical to the add insert-mode flow. Delete is scoped to the **last row only**, available from Tail view. Protected by a row-count conflict check: the client passes the expected row count; the backend rejects with HTTP 409 if the sheet was updated concurrently.
5. **Client-side duplicate confirmation** — before saving a new expense, the Add form checks loaded dataset records for matching date, case-insensitive category, and amount (non-USD amounts when provided, otherwise USD; tolerance 0.005). Dates are converted to the detected sheet format before comparison. Possible duplicates require confirmation to save or can be cancelled; edits bypass this check. This is an advisory check against loaded records, not a server-side uniqueness constraint. Confirmed saves use the normal append/insert flow.
6. **Currency:** Users configure up to 3 non-USD currencies from a dictionary of 26 (stored in `app-server/config/currencies.json` and `user_currencies` DB table). At most one non-USD currency at a time per expense, optionally alongside USD. Manual FX rate entry is supported; Add forms request a dated market rate via `GET /api/fx/rates` (proxied from `fawazahmed0/currency-api`, with a Cloudflare Pages fallback host and up-to-5-day backward date search — free, key-less, daily rates) and pre-fill it for the selected date. For today, the market rate is also offered as a *"Use market rate X.XX"* button, suffixed with the resolved date when it falls back to an earlier day's published rate. Silent fallback to manual entry on any upstream failure. Edit forms derive a rate from the existing USD and non-USD amounts when both are available. A selectable USD pill records USD-only expenses (no rate needed); the default pill follows the last saved expense, including USD. Archived currency columns remain in the sheet.
7. **No pagination** — search results capped at 100.
8. **Single sheet named "Expenses"** — no multi-sheet support.
9. **Concurrency** — relies on Google Sheets API atomic append; no manual row indexing.
10. **Session duration** — cookie lasts 30 days; business rule targets 24-hour re-auth, enforced by token expiry + refresh.
11. **No auto-creation of Config sheet** — the Config sheet is created only when the user explicitly saves a column mapping via `POST /api/config/mapping`. It is never auto-created during setup or validation flows.
12. **Explicit consent gate for column mapping** — `POST /api/config/mapping` requires `confirmed: true` in the request body. This prevents accidental overwrites of existing Config sheet data from programmatic or double-submit scenarios.
13. **Two-path setup model** — users choose between (a) creating a fresh spreadsheet from a template (default mode, no Config sheet) or (b) connecting an existing spreadsheet and optionally configuring a column mapping (config-driven mode). This design separates simple onboarding from advanced customization.
14. **Home screen is a spending dashboard** — when a user is authenticated and has expense data, `/home` renders three metric cards: TODAY (today's entries + dual-currency display, refund-aware), JUNE SO FAR (MTD total + previous-month deviation + mini ECharts line/area chart), and YEAR SO FAR (YTD total + YoY deviation). Dashboard data comes from `DatasetContext.loadDataset()` — no extra API call; in-memory cache is reused if valid. All aggregations cover all rows (all `WhoSpent` values). The current-month MTD total and previous-month comparison both extend through the later of today or the latest dated current-month expense, clamped to the previous month's length for the comparison range. The MTD chart uses exact straight daily cumulative segments and points; current-month actual data extends through the later of today or the latest dated expense, while the remaining days are shown as a gray forecast region. Completed months are entirely actual. Implemented in `app-web/utils/dashboardStats.ts` and `app-web/components/MtdSpendChart.tsx`.
15. **Setup status badge** — `Layout.tsx` overlays a green ✓ (`CheckCircle`) or red ⚠ (`AlertCircle`) badge on the Setup gear icon in the global bottom nav. Badge is computed from `ConfigContext.config.configMode`: green = sheet connected and valid; red = no sheet, or `configMode === 'config-invalid'`.
16. **Two-phase progressive dataset load** — `GET /api/expenses` binary-searches the date column (`findExpenseStartRow`); with ≥20 historical rows it returns only the last `EXPENSE_RECENT_MONTHS` months (default 24) in Phase 1, then the client (`DatasetContext`) fetches the remainder via `GET /api/expenses/history?endRow=N` in the background. `DatasetSnapshot.loadPhase` (`"recent"` | `"full"`) tracks completion.

17. **USD is mandatory when a non-USD amount is provided** — the Add form derives USD from the exchange rate whenever a non-USD currency is selected (USD cannot be typed directly in that mode), so a valid rate is required for any non-zero non-USD amount (*"Enter an exchange rate to convert to USD."*); edits of legacy rows that already carry a USD value are accepted. The backend (`validateUsdMandatory()` in `app-server/validation.js`, HTTP 400) independently rejects a non-USD amount without a USD amount.

18. **Setup sharing model** — an owner shares their full config (spreadsheet, currencies, column visibility) via `POST /api/sharing`; guests store a DB reference to the owner record (no data duplicated). `requireAuthenticatedUser` resolves the reference on every request. `edit` guests have full read/write; `view` guests are read-only (writes blocked at API + UI). Guests cannot modify Setup. When an owner's config becomes invalid, guests see a blocking `SharedConfigInvalidModal`.

19. **Append vs. insert mode for new expenses** — `POST /api/expenses` reads the date column first: dates ≥ last row (or no data / bad format / out-of-order) append via `appendExpenseRow`; an earlier date on a well-ordered sheet inserts at the correct position via `addExpenseRow` (client does a full reload after insert). `alignValuesToHeaders()` handles legacy ordering + column mapping on both paths.

20. **Month and Year details drill-down** (issue #89) — `MonthDetailsPanel.tsx` and `YearDetailsPanel.tsx` reuse `CategoryBreakdownPanel.tsx` for category tables and charts. The category table includes each displayed row's share of the displayed period total, formatted to one fractional digit and right-aligned; a zero displayed total renders 0.0%. Aggregation lives in `app-web/utils/monthDetails.ts`, computed from the in-memory dataset — no API/DB changes. `CategoryPieChart.tsx` shows a complete percentage for every rendered slice: inside when the full text fits safely in its sector, otherwise outside with a leader line. Measured text widths determine the chart gutters and responsive geometry; the legend is always a vertical list on the left (sorted by share, largest first; width capped at 35% of the container with long names truncated), and dense charts grow vertically rather than truncating or hiding percentages. Pie-native collision handling moves only outside callouts; the registered ECharts label-layout feature explicitly disables overlap hiding. Tooltips retain each slice's category, exact amount, and share; this supersedes the read-only, `silent: true` decision from issue #94. `CategoryBreakdownPanel` rows are expandable through `showInlineDetails` (transactions, Month details) or the generic `renderRowDetails` render prop; Year details uses it to render a per-category monthly trend by reusing `YearSpendChart` (without average line or month drill-down) on the row's own `records` via `getYearMonthlyAmounts`, so grouping stays identical to the table. Row detail ids are namespaced with `useId` so concurrently expanded Month and Year panels never share ids.

21. **Row repositioning on edit** — `PUT /api/expenses/:rowNumber` delegates to `moveExpenseRow` (`app-server/google-sheets.js`): in-place `updateExpenseRow` when the new date keeps the row between its neighbors, else `addExpenseRow` then delete the original (insert-before-delete = no data loss). Client reloads on `moveMode: true`, identical to insert-mode add.

22. **Home screen metrics cache (`localStorage`)** — dashboard metrics are cached under `qe_metrics_{email}` for instant Home render, including across days: a cross-day entry is rendered immediately in a dimmed state with an `Updating… · as of <date>` hint, while the TODAY widget (and MTD, when the cache predates the current month) shows an `Updating…` placeholder instead of figures a date rollover has invalidated. Freshness is checked via `GET /api/sheet/modifiedtime` (within `drive.file` scope) **only for same-day cache**; a cross-day cache refreshes unconditionally, since the Drive check cannot vouch for period-relative metrics. Invalidated on sign-out, config clear, spreadsheet relink, and when Drive `modifiedTime` exceeds the stored timestamp. Surgical CRUD mutations rewrite the cache optimistically. Guests and URL-pasted spreadsheets get `modifiedTime: null` and fall back to a full reload (no same-day cache benefit).

23. **Transactional email for share/revoke events** — dispatched via Resend after the HTTP response (fire-and-forget); failures are logged, never surfaced to the UI. Templates in `app-server/email-templates.js`. Silently skipped when `RESEND_API_KEY` is absent.

24. **"Spent For" mandatory fixed column** — `Spent For` (ForWhom) sits between `Spent By` and `Comment` in the canonical header (server `parseSheetStructure`, client `expense.ts`), required by `validateRequiredFields()` and the Add form. Individually hideable like `Spent By` (both default to the signed-in user's email so hidden-field validation passes). History has matching `Spent By`/`Spent For` substring filters.

25. **Track budget (History burn-up)** — client-only: `BudgetTrackerPanel.tsx` is mounted only while expanded from the Budget button beside the filtered Results total. `buildBudgetTimeline()` (`app-web/utils/budgetTimeline.ts`) computes cumulative USD spend from all filtered matches, not the display limit. Overall pace is spend from the timeline start (From filter, else earliest match) through today divided by inclusive calendar days. Recent pace is spend in the last 7 inclusive calendar days divided by 7 (zero-spend days count; future expenses are excluded), and is included after 7 elapsed days. Forecasts anchor at the later of today and the latest match. At least 3 distinct spend days are required; cap-hit dates are exact in verdict data while chart projection is capped at 730 days. Spans over 90 days switch to weekly points (Monday–Sunday weeks). Verdict copy and normal/warning/alert classification live in pure `app-web/utils/budgetVerdict.ts`; the chart renders one dashed pace or a shaded band between two paces with a compact USD Y-axis. The amber verdict uses `--color-warning-text: #B45309` for readable contrast. Budget and end date are persisted in `localStorage` under `qe_budget_{email}` (one pair per user, independent of filters, kept on sign-out — no expense data is stored).

26. **Owner onboarding tour (driver.js)** — `app-web/hooks/useOnboardingTour.ts` wraps driver.js; step copy, targets, and endings live in pure `app-web/utils/onboardingTour.ts`. Steps target stable `data-tour` attributes (`currencies`, `spent-fields-visibility`, `custom-columns`, `sharing`, `add-nav`); steps whose target is absent are dropped so progress counts reachable steps only. The tour auto-starts once, only for owners, only right after a successful create/connect in the current session (`useSpreadsheetSetup.completedPath`, never persisted), and only while `session.onboardingTourSeen` is false — so pre-existing owners and later Setup visits are not auto-toured. Finishing or skipping an auto tour persists the flag per user in PostgreSQL (`users.onboarding_tour_seen_at` via `POST /api/onboarding/tour-seen`, owner-only, idempotent), so another device does not repeat it. Owners can replay via "Take a quick tour"; the variant comes from `config.connectionOrigin` (`created` → new-sheet copy, otherwise existing-sheet copy), replays always end with "Done", and replays never write the flag. Guests never see the tour.
