# QuickExpense

QuickExpense is a small web app for recording personal or family expenses into a shared Google Sheets spreadsheet.

The app is optimized for quick entry from a phone or desktop browser and supports main flows like:

- Google sign-in
- Google sheets spreadsheet setup and validation (one-time action), with ability to set up custom currencies and optional columns
- adding new expenses, edititing/deleting entered expenses
- searching through the history of submitted expenses 
- sharing the setup to other users (e.g. family members) so they don't need to setup anything, only sign in

## Links and resources

- [![Video demo](https://youtube.com)](https://youtu.be/vN44GMipeAg)
- Product landing page: [Link](https://q-expense.com?utm_source=github)
- Production application: [Link](https://app.q-expense.com?utm_source=github)

## Tech stack

- React 18 + TypeScript + Vite
- Express backend for session handling and Google OAuth / Google Sheets calls
- Vitest for unit tests

## What the app expects

QuickExpense writes to a Google Spreadsheet that contains a sheet named `Expenses`.

The header row is dynamic, based on the user's configured currencies:

`Date, [configured currencies], USD, Category, WhoSpent, ForWhom, Comment, PaymentChannel, Theme`

For example, a user who configured PLN and EUR would have:

`Date, PLN, EUR, USD, Category, WhoSpent, ForWhom, Comment, PaymentChannel, Theme`

Users can configure up to 3 non-USD currencies from a built-in dictionary of 25 via the Setup page. USD is always present. Currency columns are added to the sheet automatically when saved, and are never removed (archived currencies remain for historical data).

If the `Expenses` sheet exists and the first row is empty, the app creates the header automatically during setup.

## Prerequisites

- Node.js 22 LTS (pinned for this repo)
- npm
- A Google Cloud OAuth client with Google Sheets access enabled
- A Google account that can open and edit the target spreadsheet

### Node version pinning

This repository pins Node via `.nvmrc` and `package.json > engines`.

- Preferred Node version: `22.12.0`
- Supported range: `^22.12.0`

If you use nvm:

```bash
nvm use
```

Windows note: tests are expected to run from both PowerShell and Command Prompt on Windows 11.

## Environment variables

Create a `.env` file in the project root from the available template of `.env.example`. 


Notes:

- `GOOGLE_REDIRECT_URI` must match the redirect URI configured in Google Cloud.
- `FRONTEND_BASE_URL` should point to the frontend URL you use locally.
- The backend validates required environment variables at startup and exits early if any are missing.
- `GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY` is also required at startup and must parse as a PEM private key; otherwise the backend logs an error (triggering the alert email) and exits. Real newlines, a single line with literal `\n`, or wrapping quotes are all accepted. To set it on Fly from Windows `cmd`: `fly secrets set GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY="<single-line key with \n escapes>" -a q-expense-app`.
- `API_JSON_BODY_LIMIT` controls JSON body size accepted by `/api/*` routes. Default is `10mb` to align with the dataset payload ceiling in requirements.
- Do not commit real secrets to a public repository.

## Install dependencies

```bash
npm install
```

## Database setup

The backend requires a PostgreSQL database. For initial setup (installing PostgreSQL, creating the database, and running the schema) see [`app-server/db/database.md`](app-server/db/database.md).

## Run locally

Start both the backend and the Vite frontend:

```bash
npm run dev
```

This starts:

- frontend: `http://localhost:5173`
- backend: `http://localhost:3001`

Open the frontend URL in your browser, sign in with Google, then complete the spreadsheet setup screen.

## Build

Create the production frontend build:

```bash
npm run build
```

This generates static frontend assets in `dist\`.

## Launch after build

The current repository does not include a single packaged production server. The usual local verification flow after building is:

1. Start the backend:

```bash
npm run dev
```

2. Serve the built frontend:

```bash
npm run preview
```

By default, `vite preview` serves the frontend on `http://localhost:4173`. If you use preview instead of the dev server, update `FRONTEND_BASE_URL` so OAuth redirects back to the preview URL.

## Run tests

```bash
npm test
npm run test:integration
npm run security:audit
```

## Request logging

Backend request logs are emitted as JSON lines to stdout. Each request includes:

- `requestId` (also returned as `X-Request-Id` response header)
- HTTP method and path
- status code
- latency in milliseconds (`durationMs`)

### Admin log viewer

Rotated log files can be browsed at `/logs` (served by the backend, guarded by `requireAuthenticatedUser` + `requireAppAdmin`). To use it locally:

1. Set `ADMIN_EMAIL` (or `ALERT_EMAIL_TO`) in `.env` to the Google account email you sign in with.
2. Run `npm run dev` and sign in at `http://localhost:5173`.
3. Open `http://localhost:5173/logs` — the dev server proxies it to the backend.

### Admin usage metrics

The usage and setup-adoption panel is available at `/admin` to signed-in accounts allow-listed by `ADMIN_EMAIL` or `ALERT_EMAIL_TO` (the same app-admin allow-list used by the log viewer). It does not require the administrator to have a spreadsheet setup. Before deploying a server version that collects usage metrics, apply migrations 013 and 014 in order; see [`app-server/db/database.md`](app-server/db/database.md). Tracking history starts when instrumentation is activated and is not backfilled, so initial 30-day periods can be partial or unavailable. Collection gaps are shown in the panel.

### Integration tests env setup

Keep integration test variables in `.env` (gitignored):

```env
GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"
TEST_SHEET_BLANK=your-sheet-id
TEST_SHEET_INVALID=your-sheet-id
TEST_SHEET_VALID=your-sheet-id
```

- `app-server/config/service-account.json` **is committed to git**. Its `private_key` field holds the `${GOOGLE_SERVICE_ACCOUNT_PRIVATE_KEY}` placeholder instead of a real key — set the actual PEM value via this env var and never commit the real key.
- All three spreadsheets must be shared with the service account `client_email` as `Editor`.

## Main user flows

- `Setup`: save and validate the Google Sheets URL
- `Add`: append a new expense row
- `Tail`: show up to the last 20 rows
- `Search`: filter loaded expenses by category and comment text

## Contributing

QuickExpense is a solo-maintained project, so external pull requests aren't accepted right now. Here's how you can help instead:

1. **Report bugs / suggest ideas** — open an [issue](../../issues) with as much detail as possible (steps to reproduce, screenshots, expected vs. actual behavior, or a clear description of the feature you'd like to see).
2. **Support the project** — if QuickExpense is useful to you, consider [buying me a coffee](https://buymeacoffee.com/qexpensesux) via the link on the [project landing page](https://q-expense.com).

Every report and contribution — even just an idea — genuinely helps shape where the project goes next. Thank you!

## Notes for publishing

Before pushing this project to a public GitHub repository, make sure you only copy source code, tests, and safe configuration files. Exclude local secrets, session data, and any private runtime files.
