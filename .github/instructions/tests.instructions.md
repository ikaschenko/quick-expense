---
applyTo: "tests/**"
description: "Test conventions for Vitest test files."
---

- Use **Vitest** (`describe`/`it`/`expect`), not Jest.
- One test file per source module: `tests/<moduleName>.test.ts` (or `.test.js` for server modules).
- Group tests with `describe("<functionName>")`. Use `it()` with descriptive names: `it('should reject draft when amount is negative')`.
- Use `it.each` for tabular input/output scenarios.
- Do not mock what you can call directly — test pure functions with real inputs.
- Each test should test one behavior. Keep test data inline and minimal.
- Target at least **85% test coverage for new code** to stay above SonarQube's 80% new-code quality gate, and maintain at least **75% overall codebase coverage**.
- Integration tests (`tests/<name>.integration.test.js`, config `vitest.integration.config.ts`):
  - File header comment names the test resource (spreadsheet ID, endpoint, fixture) and says not to delete/rename it.
  - Load config with try/catch; if credentials are missing, fail loudly listing the missing vars (see `google-sheets.integration.test.js`) — never skip silently.
  - Inline expected values as constants at the top; use 30–120 s timeouts for network tests.
  - Run with `npm run test:integration` directly — never infer config state from a shell env-var check (`.env` is loaded by the vitest config, not the shell).
- Cover the relevant risk categories for changed behavior:

| Category | Examples |
|----------|----------|
| Happy path | Normal inputs producing expected output |
| Null/empty | `null`, `undefined`, `""`, missing fields, empty arrays |
| Boundary | Zero, negative numbers, max-length strings, single-element arrays |
| Malformed input | Wrong types, invalid formats, bad dates, invalid URLs |
| Error paths | API failure, network error, auth expiry, permission denial |
| Return/observable contract | Correct return type, rendered state, emitted request, persisted value |

- Reference patterns: `tests/client/validation.test.ts`, `tests/client/search.test.ts`, `tests/client/spreadsheet.test.ts`, `tests/client/AddExpensePage.test.tsx`, and `tests/server/store.test.js`.
