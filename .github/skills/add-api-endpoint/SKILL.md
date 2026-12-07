---
name: add-api-endpoint
description: "Scaffold a new API endpoint end-to-end: backend route, frontend service call, types, and tests. Args: path, HTTP method, description, auth required."
disable-model-invocation: true
---
Add the endpoint described by the user (path, HTTP method, purpose, auth yes/no). If any of these is missing, ask before starting. Steps, in order:

1. **Route** — in `app-server/index.js`, following the existing route and error-handling patterns. If auth is required, chain `requireAuthenticatedUser` plus the right guard per [server.instructions.md](../../instructions/server.instructions.md). POST/PUT/PATCH/DELETE need the `X-Requested-With: fetch` CSRF check like existing routes.
2. **Types** — new request/response shapes go in `app-web/types/expense.ts` only; skip if reusing existing types.
3. **Service** — add an exported function in the fitting `app-web/services/*.ts` using `requestJson`/`requestNoContent` from `http.ts`.
4. **Wire-in** — call it from the context (Auth/Config/Dataset) if it affects shared state, otherwise from the page component.
5. **Tests** — per [tests.instructions.md](../../instructions/tests.instructions.md): non-trivial request shape, new pure logic, route validation/guard behavior.
6. **Verify** — `npm run build` and `npm test` must pass.
7. **Docs** — for a non-trivial endpoint, add a row to the `architecture.md` §6 endpoint table (method, path, auth, request/response, purpose).
