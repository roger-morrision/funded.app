# Continue Devnet financial verification

**Goal:** Continue the authorized Devnet maintenance and verification, close independently reproducible defects or evidence gaps, and leave concrete owner prerequisites. Mainnet stays untouched.

**Spec:** User's continuation of the Devnet-only fix/verify/deploy request and explicit parallel-agent instruction. Baseline source release `728a9bfa`, documentation commit `2e29316b`.

**Approach:** Investigate current Daily/holder evidence, exercise durable restore with isolated local fixtures, and prepare a bounded fresh buyback recovery proposal using read-only inputs. Root coordinates changes and any deployment. Existing policy, originals, deadlines, resource/spending caps and closed case statuses are binding.

## Constraints

- No Mainnet deployment, configuration, wallet, transaction or signing work.
- No reopening consumed migration or incomplete synthetic scale cases; preserve their archives and original identities.
- Read-only live diagnostics only unless root has separately admitted an exact fresh financial case. Preparing a proposal does not authorize spending.
- Owner identity/wallet/OTP journeys require the owner. No impersonation or private-key loading for diagnostics.
- Isolated restore tests must use local Docker/disposable synthetic stores with no live authority keys or live bank substitutions. Do not launch an authority-bearing local Devnet API.
- Root owns commits, shared test registry, deployment and final evidence. Agents own disjoint files and never mutate remote services.
- Reproduce behavioral defects before fixing them. Distinguish modeled restore, historical receipt reconciliation and fresh live financial acceptance.

## Work

- [x] Daily/holder: inspect current ordinary-period evidence and pending common-USD coverage; fix proven indexing/history defects with focused regressions.
- [x] Restore: exercise real local PostgreSQL/FILE backup/restore and process restart boundaries with retained original identities; fix proven tooling/store defects without changing policy.
- [x] Buyback: refresh public/service/approved source readiness and prepare an exact bounded proposal or precise blockers without transactions or new signatures.
- [ ] Root: inspect actual historical native proof where available, integrate and independently review any changes, run appropriate checks and deploy changed source to Devnet if needed.
- [ ] Root: record exact verification scope, compare Mainnet identities and list remaining owner actions.
