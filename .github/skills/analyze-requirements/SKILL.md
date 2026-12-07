---
name: analyze-requirements
description: "Use when analyzing feature requirements, finding gaps or inconsistencies in a described feature, validating acceptance criteria, questioning scope, or checking alignment with the existing architecture. Asks clarifying questions — no code edits."
---

# Analyze Requirements

## When to Use

- User describes a new feature or change request and wants gap analysis.
- Validating whether a described behavior conflicts with existing modules or architecture constraints.
- Checking if proposed API endpoints, types, or config keys overlap or conflict with existing ones.
- Reviewing acceptance criteria for completeness before implementation.

## Procedure

1. **Load context.** Read `architecture.md` §12 (constraints) plus only the sections the feature touches, and grep `docs/QuickExpense_business-requirements.md` headings to read only the related parts — not whole files.
2. **Parse the requirement.** Extract the layers involved (component, context provider, service, backend route, Google Sheets), affected data entities, implied endpoints/types/constants, and which providers (Auth, Config, Dataset) change.
3. **Gap analysis.** For each element: is the input source and output defined? Are error/edge cases covered (network failure, missing data, auth expiry, empty spreadsheet)? Any implicit assumptions about Sheets structure?
4. **Conflict check.** Against `architecture.md` §12 and the project conventions: multi-sheet support, `app-server/` ↔ `app-web/` imports, bypassing `http.ts`, changing the Auth → Config → Dataset nesting, duplicating existing `utils/`/`services/` logic, unapproved dependencies.
5. **Output.** **Gaps** (numbered, each with a suggested resolution), **Conflicts** (with module/§12 references), **Assumptions** needing confirmation. Prefix each item needing a decision with `QUESTION:`.

## Rules

- Analysis only — no code edits.
- Ground findings in actual module names, types, and architecture sections.
- If the requirement is clear and complete, say so briefly.
