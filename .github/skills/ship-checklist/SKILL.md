---
name: ship-checklist
description: "Pre-release quality gate: run before pushing a finished feature to production. Verifies tests, build, security, coverage, and documentation."
disable-model-invocation: true
---
Run the gates in order; fix a failing gate before moving on.

1. **Build** — `npm run build` must be clean.
2. **Tests** — `npm test`, then `npm run test:integration` (always run it; never infer a skip from a shell env-var check). All must pass; report passing/failing counts.
3. **Security** — `npm run security:audit`. Report each finding (package, severity); fix high/critical, flag moderate/low for human review. For source-level review use [SECURITY-CHECKLIST.md](../../SECURITY-CHECKLIST.md).
4. **Coverage spot-check** — for each file changed in the current feature (git diff), check a test in `tests/` exercises the changed behavior, using the risk categories in [tests.instructions.md](../../instructions/tests.instructions.md). Mark ✅ covered | ⚠️ partial | ❌ missing; write tests for ❌ before continuing.
5. **Docs** — check docs reflect the change per [docs.instructions.md](../../instructions/docs.instructions.md); update stale ones.

Finish with:

```
## Ship Report
Tests: [N passing, 0 failing] | Build: clean | Security: [0 vulns | findings] | Coverage: [all tested | gaps] | Docs: [up to date | stale items]
Ready to ship. ✓   (or: ⚠️ outstanding: …)
```
