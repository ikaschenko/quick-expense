---
applyTo: "architecture.md,README.md,docs/QuickExpense_business-requirements.md,app-server/db/database.md"
description: "Which documentation section to update for which kind of change."
---

Single source for the change → doc mapping. Update only the sections related to the current task.

| Change | Update |
|---|---|
| New/changed API endpoint | endpoint table, `architecture.md` §6 |
| New/changed DB table or column | `architecture.md` §7.1 and migration list in `app-server/db/database.md` |
| New DB migration file | `architecture.md` §7.3 and the `psql` command list in `app-server/db/database.md` |
| Changed context shape or service method | `architecture.md` §8 |
| New/changed user-facing behavior | `docs/QuickExpense_business-requirements.md` (affected sections only) |
| File renamed or moved | every reference in `architecture.md`, `README.md`, `.github/` files |

When a doc must be read first, grep its `## ` headings and read only the relevant section.
