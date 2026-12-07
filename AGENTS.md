# Mobility (Cardvert) repository instructions

The one repository-wide instruction file. The nearest nested `AGENTS.md` (such as `frontend/AGENTS.md`) may add stricter rules for its directory.

## Development stage and replacement policy

**Cardvert is still in development: no real users, no live customer data, no production consumers.** Current URLs, APIs, schemas, stored formats and behaviour are development artifacts, not compatibility commitments. When the owner asks to change, replace or delete something, build the new design and remove the old one within that scope: no old URLs, redirects, aliases, API versions, shims, fallbacks, dual formats or deprecated code kept for hypothetical users, and no migration, backfill, backup or rollback work just to preserve disposable development data. Update callers, links, tests, fixtures, seeds and docs together. Keep a legacy path only when the owner asks or a verified current external integration needs it. Security, privacy, money correctness, delivery checks and approvals still apply. Reassess when the owner confirms real users.

## Look up, don't read whole files

- `docs/requests.md`: grep the REQ id you are working on.
- `docs/client-decisions.md`: read only the topic section the change touches.
- `docs/decisions-log.md`: grep the D and Q ids cited by that topic or row.
- `docs/architecture.md`: the Core part, plus section 12 when placing new code and the domain sections the change touches.
- Launch-gate work only: `docs/progress.md` (sole authority for package order, status and external gates) and that package's section of `docs/delivery-contracts.md`.
- External accounts, domains or deployments: read `docs/account-access.md` (local, git-ignored) first. Use existing credentials; do not rotate or reconnect unless the owner asks; update it when access changes.

## Owner and client work

1. **Record first.** Before any other edit, add a `docs/requests.md` row (next `REQ-NNN`, its rules).
2. **Changed client rule:** update its topic in `docs/client-decisions.md`. A change to product behaviour, money, privacy, eligibility or security also gets a new decisions-log D-row and the matching Q-row update, all in the same commit.
3. **Never invent a client value.** An unanswered value stays unset and fails closed; the question becomes a `NEEDS ANSWER` request.
4. **Architecture (D186):** edit a design rule in place in `docs/architecture.md` only when it changes; no changelog or amendment entries.
5. **API contract changes** update every baseline (`openapi.json`, `docs/api/openapi.snapshot.json`, `frontend/src/lib/api/schema.d.ts`) and rerun the R14-B native contract fixtures when they change.
6. **Test locally only what the change touches;** the full suite runs in CI.
7. **Push, then merge only on green CI (D41, D169):** push the branch and open a pull request (a draft is fine). Merge it into `master` only after the pull request's full CI passes on the exact head SHA being merged; merge commits only, never squash. The one exception is D135's strictly receipt-only final commit; its reuse conditions are in decisions-log D135.
8. **Close it:** mark the request `DONE` with the implementing commit and add "Built in `<commit>`" to the topic history.

Commit, push, deployment, provider calls and any external-account action each need the owner's explicit approval. Keep unrelated changes intact. Launch-gate work follows `docs/progress.md`; owner work does not move its queue unless the owner reprioritises.

## Workers and reviews

- At most two active workers, with explicit disjoint file ownership. Only the controller edits `docs/progress.md`.
- Review-required work: one independent plan review before building and one independent, consolidated post-build review before merging. Money, privacy, security, native and deployment changes also get their specialist review.
- A FIX blocks only for a realistic failure the change causes or a missed acceptance criterion; edge races are follow-ups. If the same issue is FIXed twice, stop and tell the owner.
- No iterative evidence-only commits: write committed evidence once, after the change is stable, and never embed the containing commit's SHA.
