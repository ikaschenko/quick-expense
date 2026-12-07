---
name: refactor-safely
description: "Refactor code safely: snapshot test results before changes, apply refactoring, re-run tests, and verify no regressions. Arg: refactoring goal."
disable-model-invocation: true
---
Refactor per the user's stated goal, with tests green before AND after. Behavior must not change.

1. **Baseline** — run `npm test`. If anything fails, stop and report; don't refactor on a red suite.
2. **Understand** — read the files involved and the tests covering them.
3. **Cover gaps first** — if code being moved/split lacks tests, add them before touching production code and confirm they pass.
4. **Refactor** — structure only; remove imports/variables/functions your change orphaned. If a behavior change is needed, flag it and get confirmation.
5. **Verify** — `npm run build` and `npm test` must both pass.
6. **Report** — files changed (one line each), test results before vs after, any behavioral difference (expected: none).
