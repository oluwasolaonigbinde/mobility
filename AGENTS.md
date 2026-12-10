# Mobility (Cardvert) repository instructions

The one repository-wide instruction file. The nearest nested `AGENTS.md` (such as `frontend/AGENTS.md`) may add stricter rules for its directory.

## Development stage and replacement policy

**Cardvert is still in development: no real users and no live customer data.** Current URLs, APIs, schemas, stored formats and behaviour are development artifacts, not compatibility commitments. When the owner asks to change, replace or delete something, build the new design and remove the old one within that scope: no old URLs, redirects, aliases, API versions, shims, fallbacks, dual formats or deprecated code kept for hypothetical users, and no migration, backfill, backup or rollback work just to preserve disposable development data. Update callers, links, tests, fixtures, seeds and docs together. Keep a legacy path only when the owner asks or a verified current external integration needs it. Security, privacy, money correctness, delivery checks and approvals still apply, and the deploy targets below count as production. Reassess when the owner confirms real users.

## Look up, don't read whole files

- `docs/requests.md`: grep the REQ id you are working on.
- `docs/client-decisions.md`: read only the topic section the change touches.
- `docs/decisions-log.md`: grep the D and Q ids cited by that topic or row.
- `docs/architecture.md`: the Core part, plus section 12 when placing new code and the domain sections the change touches.
- Launch-gate work only: `docs/progress.md` (sole authority for package order, status and external gates) and that package's section of `docs/delivery-contracts.md`.
- External accounts, domains or deployments: read `docs/account-access.md` (local, git-ignored) first. Use existing credentials; do not rotate or reconnect unless the owner asks; update it when access changes.

## Environments

- **Production** (the client and PM test there): terraxmedia.com (the Hetzner preview), the driver app's Expo Go channel and its APK pre-releases. Deploys there follow the approvals below; test state there is created only through the app's own screens. Deploy facts are in `docs/account-access.md`.
- **Phone-only behaviour:** driver-app changes that touch networking, storage or native modules are checked in Expo Go or on an Android device before they're reported as fixed (the laptop's T3 Device hub). If no device is available, say so before building and report the change as unchecked on a phone.

## Owner and client work

1. **Record first.** `docs/requests.md` is this project's tracker. Before any other edit, fetch, then add a row with the next free `REQ-NNN` (check open branches and pull requests too) and its rules.
2. **Changed client rule:** update its topic in `docs/client-decisions.md`. A change to product behaviour, money, privacy, eligibility or security also gets a new decisions-log D-row and the matching Q-row update, all in the same commit.
3. **Never invent a client value.** An unanswered value stays unset and fails closed; the question becomes a `NEEDS ANSWER` request.
4. **Architecture (D186):** edit a design rule in place in `docs/architecture.md` only when it changes; no changelog or amendment entries.
5. **API contract changes** update every baseline (`openapi.json`, `docs/api/openapi.snapshot.json`, `frontend/src/lib/api/schema.d.ts`) and rerun the R14-B native contract fixtures when they change.
6. **Test locally only what the change touches;** the full suite runs in CI.
7. **Push, then merge only on green CI (D41, D169):** push the branch and open a pull request (a draft is fine). Merge it into `master` only after the pull request's full CI passes on the exact head SHA being merged; merge commits only, never squash. The one exception is D135's strictly receipt-only final commit; its reuse conditions are in decisions-log D135.
8. **Close it:** mark the request `DONE` with the implementing commit and add "Built in `<commit>`" to the topic history.

Standing approval (owner, 10 Dec 2026): commit, push, open pull requests and merge on green CI (step 7). Deploys, provider calls and any other external-account action need the owner's explicit approval, except driver-app test builds for the PM: publishing a new Expo Go update or APK test link needs no second approval, and a temporary or diagnostic build goes back to the merged version afterwards. Keep unrelated changes intact. Launch-gate work follows `docs/progress.md`; owner work does not move its queue unless the owner reprioritises.

## Workers and reviews

- Reviews follow the `delivery` skill. Money, privacy, security, native and deployment changes also get their specialist review.
- Only the controller edits `docs/progress.md`.
- No iterative evidence-only commits: write committed evidence once, after the change is stable, and never embed the containing commit's SHA.
