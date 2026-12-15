# Mainnet launch library ownership implementation plan

> **For agentic workers:** Apply systematic debugging and test-driven development; implement this bounded task inline without commits or deployment.

**Goal:** Preserve complete direct-call lifecycle ownership and exact saved-original acknowledgements before future application integration.
**Architecture:** Extend the existing handoff/transport lifecycle pattern to preparation, persistence, archive and registration. Snapshot caller input only after release admission and verify the WeakMap preparation identity before capturing its values.
**Tech stack:** Existing Node 24 ES modules, node:test, actual isolated PostgreSQL runner; no new dependencies.
**Spec:** `docs/remaining-financial-flows-2026-12-14.md`; delegated 15 December Mainnet library edge-case audit.

## Global constraints

- No routes, signer issuance, Mainnet activation, custody policy, budget or deployment changes.
- Preserve original messages, signatures, durable store ownership and default refusal before dependency access.
- Keep complete operations owned until every awaited RPC and database action finishes.

## Review focus

- Closed operation admission must refuse before caller request/store/RPC access.
- Drain must retain suspended direct preparation and registration/archive work.
- Caller changes during durable readback must not change acknowledged signed-wire identity.
- The exact process-created prepared descriptor must still be required for saving.
- Unknown outcomes and expired originals remain reconciliation-only.

### Task 1: Own complete launch library operations

**Files:** Modify `server/mainnet-launch-preparation.mjs`, `server/mainnet-launch-registration.mjs`; create `tests/security/mainnet-launch-lifecycle.test.mjs`; extend `tests/native-linux/mainnet-launch-postgres.test.mjs`.

- [x] Add and run a failing portable suspended-preparation/drain and closed-admission regression.
- [x] Add and run an actual PostgreSQL archive-acknowledgement mutation regression.
- [x] Wrap all four exported asynchronous entry points in `trackProcessOperation`; admit before touching caller dependencies; capture stable request/deployment and verified preparation values.
- [x] Re-run focused portable and actual PostgreSQL preparation/handoff/transport cases.
- [x] Report exact results and application/custody/review gates still open; root performs integrated review and broader checks.

## Execution ledger

- Root approved the bounded lifecycle and mutable ACK repair; no admission issuer will be invented.
- Aggregate deployment cap removal is intentional; the separate contract funding ceiling remains root-owned and unchanged here.
- RED evidence: escaping drain and sealed admission (two portable failures); wrong archive hash and unowned archive/registration (three actual PG failures); post-COMMIT descriptor mutation acknowledgement (one actual PG failure); accessor-based seal substitution (one actual PG failure); expanded sealed and unadmitted option-getter cases (one portable failure each).
- Focused verification: 42 portable Mainnet cases passed; 42 actual isolated PostgreSQL original/handoff/transport/ownership cases passed. The unit selection passed 395 cases across 99 files before the final wrapper input-order refinement; root's integrated verification supersedes that intermediate unit run.
- Root review requested closed-boundary refusal before env/deployment/options access. All option reads now occur inside the tracked callback, followed by financial admission before request/dependency getters. The captured proposal hash is checked against the actual WeakMap seal after cloning.
- Exact remaining application/custody/approval inputs are recorded in `docs/mainnet-browser-integration-gaps-2026-12-15.md`. No activation or deployment occurred.
