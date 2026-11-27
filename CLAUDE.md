# Rooftree (House Hold Audit) – working rules

Design notes, ADRs and the roadmap live in Obsidian: `Claude Projects/House Hold Audit/` (hub, Roadmap, Data Model, Audit Log Spec, ADRs).

## Test-driven development (mandatory)

Every change to behaviour is built test-first with the red → green → refactor cycle (ADR-007):

1. **Red.** Write the smallest test that describes the next bit of behaviour. Run it and **watch it fail for the right reason**: an assertion failure or a missing export, not a typo or a broken import of something unrelated. A test that passes before the code exists proves nothing; fix the test.
2. **Green.** Write the least code that makes that test pass. No extra features, options or "while I'm here" changes.
3. **Refactor.** With every test green, clean up names, duplication and structure in both the code and the tests. Run the suite after each step; it must stay green.
4. Repeat with the next test. Keep cycles small, from minutes up to about an hour.

House rules on top of the cycle:

- **Bugs start with a failing test** that reproduces them; the fix comes after.
- **No production code without a test that needed it.** Configuration, process entry points (`apps/server/src/server.ts`) and pure markup are the only exceptions; they are covered by the Docker end-to-end run.
- **Database behaviour is tested against real PostgreSQL 18** (`npm run test:db`), never mocks: triggers, grants, constraints and the audit chain are the product's core guarantees.
- **Tests are the spec.** Name tests as sentences about behaviour ("rejects a backdated entry"), one behaviour per test, and keep test data readable.
- **Commit test and code together** once green, so every commit on `main` passes CI. Mention the red step in the PR description when it matters.
- **Coverage floors only go up.** `vitest.config.ts` holds the floors (the shared package is held higher). When a change raises coverage, raise the floor in the same PR. Never lower it to get a build through.
- **Don't weaken a test to make it pass.** If a test is wrong, say why in the commit message.

### Commands

| What | Command |
|---|---|
| Watch mode while working (no database) | `npm run test:watch` |
| Everything, including database tests, in a throwaway Postgres 18 container | `npm run test:db` |
| The same, watching | `npm run test:db -- --watch` |
| Coverage with the floors CI enforces | `npm run test:db -- --coverage` |
| One file or test | `npm run test:db -- apps/server/test/audit-guardrails.test.ts -t "backdated"` |

## Other conventions

- Money is integer cents; calendar dates are `YYYY-MM-DD` strings in Australia/Brisbane; event times are UTC with milliseconds (ADR-006).
- Every mutating action writes its audit event through `appendAudit()` in the same transaction as the change.
- Migrations are new numbered SQL files in `apps/server/migrations/`. Never edit one that has been applied.
- Before a PR: `npm run format:check && npm run lint && npm run typecheck && npm run test:db -- --coverage`.
