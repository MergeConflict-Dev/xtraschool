# What this changes

<!-- One or two sentences. Link the task ID from TASKS.xlsx, e.g. PT-038. -->

Task:

## Why

<!-- What problem does this solve? Link the decision if one was made. -->

## The four questions

Every PR answers these. "n/a" is a fine answer — an unticked box without a reason is not.

- [ ] **Pagination?** Every list endpoint this touches is cursor-paginated, filterable and sortable, with `limit` capped at 200. Lists that could exceed 10k rows are export jobs, not pages.
- [ ] **Indexes?** New or changed queries have supporting indexes. I ran `EXPLAIN` on anything that filters, sorts or joins, and there is no N+1.
- [ ] **Audit log?** Every write records actor, before, after and reason. Bulk actions are a single audit entry, not one per row.
- [ ] **Tests?** Unit tests for new logic; API tests cover pagination edges (empty, last page, ties on the sort key) and the auth matrix. `packages/core` stays at 90%.

## Checks

- [ ] Secrets stay in Secret Manager — nothing added to the repo, `.env`, or CI config
- [ ] Children's data: no new personal field beyond roll number, name, school, organiser, state, class
- [ ] Reads are scoped by evaluation or folder **in the query**, never filtered in Python
- [ ] Any user-facing text follows the microcopy rules in `docs/DESIGN.md` section 5 — sentence case, verbs first, buttons name the outcome and the count
- [ ] OpenAPI changed? `packages/api-client` regenerated and committed

## Screenshots

<!-- UI changes: before and after, light and dark. Delete if not applicable. -->

## Reviewers

Changes to `packages/core` or `infra/migrations` need **two** approvals.
