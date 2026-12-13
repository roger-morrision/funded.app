# Financial Process Lifecycle Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans; write behavioral tests before implementation.

**Goal:** Make a future API process seal admission and join accepted financial work before reporting ordinary graceful drain.
**Architecture:** One process-owned lifecycle tracks roots and scoped children. Retained worker controllers stop scheduling; raw signer/send promises remain owned beneath response deadlines; FILE and PG close only after accepted continuations finish.
**Tech stack:** Existing Node 24, promises/timers, HTTP/WebSocket, PostgreSQL and scoped async ownership; no new dependency.
**Spec:** Verified audit of `98c064df57cfc16386042d4268059662a0083ab8` and the contract below.
**Status:** Implementation authorized by the owner's request to fix retirement and deploy both networks. Baseline `b3123ea9` includes the completed price/signature fixes. No operational retirement or drain certification is inferred from authorization or source tests.

## Concrete implementation interfaces

`server/process-lifecycle.mjs` exports `createProcessLifecycle()`, singleton `processLifecycle`, and `trackProcessOperation(name, work)`. A lifecycle provides `runRoot({group,name,fatal=false},work)`, `runOperation(name,work)`, `sealRoots(groups)`, `drain(groups)`, `recordFailure({group,name})` and safe `stats()`. Groups: `http`, `worker`, `maintenance`, `claim`, `operation`, `feed`. Accepted work runs in an AsyncLocalStorage scope with `runChild(name,work)`. A child's group/owner is inherited; it remains tracked after its parent completes. Closed scopes refuse late child creation. Operation failures are joined but only explicitly fatal roots/durability failures latch; the existing HTTP rejected-handler latch remains independent.

`server/worker-lifecycle.mjs` exports `createWorkerLifecycle({name,group='worker',lifecycle=processLifecycle})`. Methods: `run(work)` (returns a promise, resolves false without invoking work after stop), `timeout(work,ms)` and `interval(work,ms)` (retained native timer handles; callers retain existing unref behavior), one-way idempotent `stop()`, async `drain()`, boolean getter `stopped`. It does not introduce coalescing; existing per-worker busy/coalescing behavior remains. Unexpected worker-root rejection is fatal for that controller's drain. All raw work and finalizers must be returned/awaited or explicitly tracked, not hidden behind a timeout-facing promise.

Root serializes Git and security-inventory edits. Worker implementer owns financial worker modules and bootstrap aggregator. Claim implementer owns job factories and the deepest timed-out signing/submission bodies. Root owns primitives, listener/index, store durability and ancillary writers. Legacy recovery is independently audited against the actual old source; no live signal, force, latch clearing or original deletion is authorized by an implementer task.

## Constraints and release boundary

- Old Devnet primary PID 8 remains unretired. New source cannot retrofit ownership into it or certify its past drain.
- Preserve genuine unhandled-handler failure, `DRAIN_UNCONFIRMED`, repeated-signal idempotence and no automatic forced exit.
- Preserve exact signed originals, pre-sign reservations, durable archive-before-send acknowledgements, native evidence bounds and original-only reconciliation.
- Timeout never proves non-payment. Process quiescence does not certify on-chain finality or authorize replacement sends.
- Preserve API-only scheduling, Mainnet admission gates, providers, limits, wallet binding and custody policy.
- Never serialize controllers, closures, scopes, signer-bearing contexts, environment or raw exceptions into role/status logs.
- Complete one coordinated follow-on release unit. Intermediate commits stay unactivated; partial coverage must not grant `reward_ledger_drained` success.
- Implement after the current bounded tasks finish; preserve their final diffs, especially the Daily runtime diagnostic projection.

## Verified ownership map

| Known files / entrypoints | Existing control and missing ownership |
|---|---|
| `server/index.mjs`, `api-financial-workers.mjs` | Discard worker handles; return role summary. Retain a private controller bundle and explicit safe role projection. |
| `background-maintenance.mjs:startCommunityClaimIndex` | No return; own initial/interval timers and full index/close-expired work. |
| `background-maintenance.mjs:startV3HolderRewardWorker` | `{tick}` only; own initial/interval ticks and independent heartbeat. |
| `daily-bonus-runtime.mjs` | Recursive timer unretained and unconditionally rescheduled; needs permanent stop/join. |
| `community-delivery-runtime.mjs` | `stop()` seals timers but does not join prepare/deliver lanes. |
| `developer-auto-release.mjs` | `stop()` cancels scheduling; active journal work and PG finalizer continue. |
| `x-funding-reconciler.mjs`, `v3-paired-token-worker.mjs` | `{tick}` only; own timers and complete accepted operations, including PG-only reconciliation. |
| `trade-financial-wakeup.mjs`, `financial-flow-monitor.mjs` | Timer-only stops; immediate/manual ticks remain unjoined; monitor writes FILE. |
| `app-trade-referral-runtime.mjs`, `app-trade-referral-backfill.mjs` | Timer-only stop; manual tick/start can continue and active backfill is unjoined. |
| `background-maintenance.mjs:startShareVisitCleanup` | Startup prune awaited; recurring PG pruning has no handle. |
| `outflow-alert-runtime.mjs`, `outflow-alerts.mjs` | Boolean startup result; own PG/email task and timers, including API-only/Mainnet modes. |
| `launch-post-email.mjs`, `migration-post-email.mjs` | Timer-only stops; bootstrap discards handles. Preserve ambiguous-mail policy while joining work. |
| `v3-claim-jobs.mjs`, `v3-wallet-claim-jobs.mjs` | Private detached actors have no seal/join; response/cache lifetime differs from execution lifetime. |
| `routes/v3-reward-funding.mjs`, `v3-recipient-batch-claims.mjs`, `v3-x-claims.mjs`, `v3-x-batch-claim-jobs.mjs` | Distinct actor factories need the shared lifecycle. |
| `routes/v3-routes.mjs`, `routes/admin.mjs` | Include public, internal-X and admin residual instances and nested calls. |
| `v3-claim-automation.mjs:boundedClaimWork` | Timeout races but does not cancel/join underlying signer/submission work. |
| `creator-settlement-transaction.mjs:submitCreatorSettlement` | Journaled raw send may outlive timeout; own the inner async body beneath its race. |
| `transaction-signing.mjs`, `x-wallet-reward-transport.mjs`, `developer-release-journal.mjs`, `paired-token-wallet-claims.mjs` | Verify ownership of actual signing/send/reconciliation continuations; retain journal gates. |
| `automatic-reward-file-repository.mjs`, `reward-store-durability.mjs` | FILE seal covers active transactions/reserved slots, not PG/actors; completed failures can leave active sets. |
| `postgres-store.mjs`, `postgres/ledger.mjs` | Updates await COMMIT/ROLLBACK; pool close is not admission control or worker census. |
| `listener.mjs`, `live/account-feed.mjs`, `live/install.mjs`, `live/hub.mjs` | Feed has async stop, discarded by listener; retain startup/reconcile work. Hub reads use loopback HTTP admission. |
| `rpc-websocket-proxy.mjs` | Close handle does not seal post-signal messages/pending-connect flush; add shutdown-only admission ownership. |

## Controller and scoped-operation contract

Create `server/process-lifecycle.mjs` and `server/worker-lifecycle.mjs` with private, testable state.
- `runRoot({group,name}, work)` registers admission synchronously; groups are HTTP, worker, maintenance and claim.
- `sealRoots(groups)` is one-way: new roots refuse without running; accepted work is not canceled.
- An opaque accepted scope registers `runChild(name, work)` before invoking raw work; it cannot invent external admission.
- Accepted children retain ownership until their real promises and descendants settle, even after parent 202/timeout. Completed scopes cannot admit later timer work.
- `drain(groups)` joins to quiescence, including children created by accepted work during the join; a single mutable-set snapshot is insufficient.
- Every worker exposes permanent idempotent `stop()` and async `drain()`. Stop cancels all retained timers and prevents manual tick/start/reschedule; drain includes final persistence.
- Preserve busy/coalescing semantics. Controlled stop refusal differs from unexpected root failure; genuine unconfirmed failures remain fail-closed.
- Public logging projects fixed role names/counts only. Capabilities and key-bearing captured contexts never enter JSON.

## Required stage ordering

1. Synchronously seal HTTP/upgrades/proxy-message admission and stop worker/maintenance scheduling; repeated signals reuse the attempt.
2. Await accepted HTTP handlers and mutating responses; preserve the genuine rejected-handler latch before and after waiting.
3. Then seal detached claim creation: an admitted handler may register a job after an await.
4. Join claims, workers/heartbeats, raw signer/send promises, ancillary writers and PG finalizers; scoped archive/reconciliation children may finish.
5. Seal/drain FILE; exact pre-sign archive slots retain their one-use commit right and durability requirements.
6. Stop/join remaining feed/read work, finish owned PG operations and close the pool only when no accepted owner can issue another query.
7. Finish ordinary/upgraded socket cleanup and server closure; only then emit ordinary drain success and exit 0.

Never close stores early to manufacture quiescence or promote pending originals to finalized. Unsigned wallet actors retain their existing deadlines; no cancellation/approval-transfer/reset policy is introduced. Approval windows can reach 240 seconds, exceeding the earlier operational 120-second observation; review that mismatch separately without extending financial deadlines or forcing completion.

## Coordinated implementation phases

### Phase 1 — Smallest first task: isolated ownership primitives

Files: new lifecycle/controller modules; `tests/process-lifecycle.test.mjs`, `tests/worker-lifecycle.test.mjs`.
- [x] Write red tests for synchronous admission, permanent stop, child survival after parent timeout, completed-scope refusal and drain observing late children.
- [x] Implement only the primitives; run `node --test tests/process-lifecycle.test.mjs tests/worker-lifecycle.test.mjs` to green.
- [x] Review scope semantics before production wiring. This phase alone grants no drain certification.

### Phase 2 — Complete worker and ancillary coverage

Files: worker/maintenance map rows; new `tests/api-financial-worker-lifecycle.test.mjs`, `tests/ancillary-writer-lifecycle.test.mjs`.
- [x] Test initial/interval/recursive/manual/heartbeat paths using deferred promises/fake clocks; include PG finalizers and stopped rescheduling.
- [x] Retain controllers privately and register raw work before first await; preserve schedules/modes/financial algorithms and the completed Daily diagnostic patch.
- [x] Test signer-bearing sentinel contexts cannot leak in role logs; API-only starts no financial schedulers and Mainnet gates remain unchanged.

### Phase 3 — Actors and real timeout-operation ownership

Files: claim/routing/deadline/transport map rows; new `tests/claim-job-lifecycle.test.mjs`, `tests/claim-transport-lifecycle.test.mjs`.
- [x] Test 202 with continued execution, late admitted-handler registration, sealed actor refusal and existing wallet/signature/conflict/deadline semantics.
- [x] Gate actual `submitCreatorSettlement` raw send beyond response timeout: shutdown waits; late success/failure preserves one wire/signature and exactly one send.
- [x] Preserve no-send-after-late-blockhash/signing regressions; cover journaled automation initialization separately. Read-only proof cancellation must not race broadcasts.

### Phase 4 — Stores, listener and complete shutdown wiring

Files: FILE/PG/listener/proxy/feed map rows and `reward-shutdown.mjs`; new `tests/process-store-drain.test.mjs`, `tests/process-shutdown-order.test.mjs`.
- [x] Test reserved archive completion after root seal, unchanged 64-slot bound, unreserved-write refusal, failed durability and deferred PG COMMIT/finalizers.
- [x] Review durability failures settled before final drain: retain unconfirmed evidence without treating ordinary validation refusals as failed persistence or deleting visible originals.
- [x] Wire exact stage order; missing participant ownership must fail startup rather than select a silent no-op production drain.
- [x] Test proxy queued-forward admission, feed startup/reconcile joining, handled-500 success and genuine rejection/repeated-signal refusal.

### Phase 5 — Actual future-process Linux proof and coherent release gate

Files: new `tests/readiness/financial-process-lifecycle.test.mjs`, existing entrypoint fixture/shutdown tests, exact required cases in `config/security-tests.json`.
- [x] Real offline Linux child: accept a 202 claim, worker/heartbeat/PG work and timed-out raw single send; SIGTERM seals admission without early drain/exit.
- [x] Release fixture work; assert original-only accounting, FILE durability, PG closure, socket cleanup and exit 0 in order, including a PG-only worker.
- [x] Genuine rejection, failed durability and unresolved transport never emit success; repeated signals cannot force completion. Fixture cleanup grants no operational retirement authority.
- [ ] Run final full required suite and exact-source CI. Scoped review, source/size checks and native Linux process cases are complete; release evidence remains required. Windows termination is not Linux signal proof.
- [ ] Integrate the coherent follow-on after final verification. Production activation and old-process retirement use the separately reviewed deployment controls.

## Explicit unknowns and old-process dependency

- This audit verified named owners, not every repository-wide detached task or SDK-internal transport. Close unknown ownership before ordinary drain certification.
- Trace every financial deadline and nested API/worker signer/send caller; wrapping only outer jobs is insufficient.
- Establish accepted opaque WebSocket forwarding completion without assuming acknowledgement is native finality, replaying traffic or widening normal policy.
- Validate durability classification and PG-only finalizers against original/archive contracts; ambiguous persistence cannot become an unsupported clean claim.
- PID 8 separately requires an authorized authentic account of accepted jobs, coherent original PG/FILE archives, native reconciliation evidence and a reviewed recovery boundary.
- Owner/security review must decide the specific old-process recovery/retirement policy and stop conditions. This plan supplies no inspection procedure, force mechanism, replacement authority or retrospective certificate.
- Until that separate evidence/decision exists, PID 8 remains unretired. Healthy HTTP, stable rows, zero counters, new images and future lifecycle tests cannot certify its financial quiescence.
