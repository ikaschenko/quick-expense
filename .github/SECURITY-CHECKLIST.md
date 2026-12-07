# Quick Expense - Security Checklist

Security checks for architecture, review, and pre-ship passes. Project boundary rules (CSRF header, guards, `sharing.js`, no persisted expense rows) are in `copilot-instructions.md` and `server.instructions.md` — verify them, don't restate.

- Secrets/tokens: Google tokens and secrets stay server-side; never in browser code, logs, or error responses.
- OAuth scopes: request only the minimum required for the feature.
- Auth/access control: every protected route has the right guard chain (see `server.instructions.md`).
- Input validation: reject malformed, missing, or unexpected data at API boundaries.
- Injection: keep SQL parameterized and avoid dynamic query construction from user input.
- Data leakage: logs and responses must not include tokens, secrets, raw PII, or unrelated users' setup details.
- SSRF/deserialization: do not fetch arbitrary user-supplied URLs or deserialize untrusted payloads without validation.
- Dependencies: review new packages and security audit findings before release.
