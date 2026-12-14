# Devnet-first status — 14 December 2026

**Devnet is not yet operationally accepted, and Mainnet is not ready for deployment.** The user explicitly required Devnet completion first. This work preserves the paused legacy stack, corrects demonstrated source defects and prepares a genuine backup/recovery packet. It does not force old-process retirement or disguise unavailable flows as passed.

## Verified source corrections

- Server developer releases retain full signed originals through pending, failed, expired and finalized outcomes; historical missing-wire attempts cannot automatically prepare a replacement. The unsigned message, daily budget and payer commitments are reserved before remote signing; late signed bytes are archived before any transport refusal.
- Unresolved developer reservations do not age out after 24 hours. Current daily spend remains capped at 20,000,000 lamports, and concurrent same-payer developer commitments preserve more than 3 SOL. Native finality slots and contextual finalized balances govern release of terminal holds; missing/older balance contexts cannot authorize signing or transport. This coordinates the developer journal, not every other worker.
- Browser developer releases retain prepared message identity before wallet approval and full signed bytes before transport. Storage refusal, lost acknowledgement, changed pointers, delayed wallet replies and unknown expiry cannot silently prompt another original. Existing outcomes stay retained. Browser Storage is not an atomic cross-tab signer lock.
- Paired creator/referral/X execution is explicitly unavailable before authority signing, automation or payment because the former paths lacked a complete durable journal/native receipt proof. Existing rows and read-only amounts remain intact. **The paired payout flow is still incomplete.** Its five former modeled-success tests are explicitly superseded in [the recovery prerequisites](devnet-first-recovery-prerequisites-2026-12-14.md), not counted as successful financial acceptance.
- Combined claims preserve real SOL payments and partial token results when paired listings fail, return malformed data or become unavailable. Unknown amounts remain unknown, and disabled execution does not trigger a new wallet approval.

Independent review reproduced and corrected aged-reservation, aggregate payer-floor and balance/finality race defects. Its final scoped verdict found no remaining Critical/Important findings in these safety changes.

## Current operational boundary

Read-only SSH/proc observations found six paused Devnet services: app, agency worker, fee collector, buyback worker, RPC gateway and price signer. Original app PID8/start ticks864231 remains retained, alongside the prior bridge processes. The old image lacks the new lifecycle module. A separate recovery-hold container serves HTTP and advertises `f1dc7a2a`; public availability does not certify the old financial actors.

The original containers, reservations and financial records were not unpaused, restarted, signaled, replaced or deleted. Mainnet services were not changed. [Whitelisted live evidence](evidence/devnet-first-live-state-2026-12-14.json).

## Backup and restore evidence

At 01:29 UTC, a new private logical PostgreSQL backup and exact reward FILE were captured while all six paused identities remained unchanged. The FILE SHA-256 remained `2fe31f01731dfa22c68967c2f105eb1e3a368b6dd4289ed668063952e7c2cd6c`; its 16,570,588 bytes and 7,761 schedule rows are preserved. Both backup files were copied privately and hash-verified; raw records/credentials were not published.

An actual disposable PostgreSQL restore with networking disabled matched sorted row-JSON SHA-256 and counts for **all 28 public tables / 19,729 rows**. The first restore attempt failed and remains separately recorded; its cause was not established. The later successful attempt is independent evidence. This proves the stated database/FILE backup integrity, not native finality, complete job coverage or safe old-process retirement. [Restore evidence](evidence/devnet-first-restore-2026-12-14.json).

All six services' currently retained Docker logs were also copied privately and hash-verified (4,956,772 bytes total), with all paused identities unchanged. Private Windows ACLs were read back: only the current user, SYSTEM and Administrators are allowed. Rotation and unlogged work remain possible; these logs are not a complete accepted-work census. [Sanitized preservation metadata](evidence/devnet-first-log-preservation-2026-12-14.json).

## Validation

- Six focused files: **77/77 passed**, no failures/skips, including original retention, budget concurrency/context, unavailable paired paths and browser Storage boundaries.
- Current-source native Linux run: **93/93 passed**, no failures/skips, including the focused cases and real lifecycle/recovery signals. Source/dependency image qualifications remain explicit; this is not a production custody certificate.
- Syntax: 2,026 JavaScript files. Source budget: 2,331 maintained files. CSS budgets and both Devnet/Mainnet browser production builds passed. No service was deployed by these builds.
- All 1,805 previous required security cases remain registered. The complete final security run passed **1,933/1,933 cases**, including all **1,850 required cases across 289 files**, with no failures or skips. The final paired client checks additionally passed 33/33 across five files.
- Previously verified `559b6e26` Mainnet library source remains undeployed; its own 1,888-case security / 37-case PG evidence does not certify these later Devnet changes.

[Exact local source hashes and check scope](evidence/devnet-first-fixes-2026-12-14.json) distinguish the native backend snapshot from later portable client checks. Local file-byte hashes are evidence for the tested worktree snapshot, not a deployed immutable release identity.

## Gates still open before Mainnet readiness

1. Authentic accepted-job/original coverage, native reconciliation and a reviewed recovery/retirement boundary for the paused legacy process, including historical missing wires and detached in-memory work.
2. Exact immutable Devnet candidate/configuration/rollback acceptance and healthy ordinary application/workers after that boundary is established.
3. Full paired journal/transaction-local receipt verifier and genuine paired payment/recovery acceptance. A503 safety gate is not a completed flow.
4. Actual owner X/new-wallet/admin negative journeys; current-policy ordinary-day Daily/holder rewards; genuine community/scale/history evidence; curve/AMM accepted-send recovery; financial restore with uncertain originals, rotation, complete host recovery and endurance.
5. Only after Devnet closeout: Mainnet application integration, exact executable/custody/guardian/economic admission, complete funding packet and all 14 selected-program live cases.

The [Devnet-first plan](superpowers/plans/2026-12-14-devnet-first-recovery.md) and [source-bound recovery prerequisites](devnet-first-recovery-prerequisites-2026-12-14.md) govern the next work. Closed owner Quick Buy, positive admin withdrawal, 17 historical Daily payouts and consumed bootstrap cases remain closed.
