# Devnet-first status — 14 December 2026

**Devnet financial flows are not yet accepted, and Mainnet is not ready for deployment.** The user required Devnet completion first and subsequently authorized clearing the old testing generation. Its six legacy services were retired with private archives preserved. A fresh read-only preview is now deployed on funded.vip with financial admission false. Completing and accepting the financial flows remains separate work. Unavailable flows are not counted as passed.

## Verified source corrections

- Server developer releases retain full signed originals through pending, failed, expired and finalized outcomes; historical missing-wire attempts cannot automatically prepare a replacement. The unsigned message, daily budget and payer commitments are reserved before remote signing; late signed bytes are archived before any transport refusal.
- Unresolved developer reservations do not age out after 24 hours. Current daily spend remains capped at 20,000,000 lamports, and concurrent same-payer developer commitments preserve more than 3 SOL. Native finality slots and contextual finalized balances govern release of terminal holds; missing/older balance contexts cannot authorize signing or transport. This coordinates the developer journal, not every other worker.
- Browser developer releases retain prepared message identity before wallet approval and full signed bytes before transport. Storage refusal, lost acknowledgement, changed pointers, delayed wallet replies and unknown expiry cannot silently prompt another original. Existing outcomes stay retained. Browser Storage is not an atomic cross-tab signer lock.
- Paired creator/referral/X execution is explicitly unavailable before authority signing, automation or payment because the former paths lacked a complete durable journal/native receipt proof. Existing rows and read-only amounts remain intact. **The paired payout flow is still incomplete.** Its five former modeled-success tests are explicitly superseded in [the recovery prerequisites](devnet-first-recovery-prerequisites-2026-12-14.md), not counted as successful financial acceptance.
- Combined claims preserve real SOL payments and partial token results when paired listings fail, return malformed data or become unavailable. Unknown amounts remain unknown, and disabled execution does not trigger a new wallet approval.

Independent review reproduced and corrected aged-reservation, aggregate payer-floor and balance/finality race defects. Its final scoped verdict found no remaining Critical/Important findings in these safety changes.

## Current operational boundary

The initial read-only SSH/proc observations found six paused Devnet services and original app PID8/start ticks864231 with its bridge processes. Those dated observations remain in [the live evidence](evidence/devnet-first-live-state-2026-12-14.json).

The user's later instruction, **“not available, you can clear it as it is all testing data”**, supplied the disposition for this old Devnet testing generation. At 02:21–02:26 UTC the exact six services were contained, restart disabled and network attachments removed while paused, then deliberately terminated using the host-qualified direct KILL path. All recorded primary/bridge/worker process identities are gone. The first attempt stopped at snapshot-output validation after the price signer; an independently reviewed exact-state continuation completed the other five. Stopped writable layers and before/after PG/FILE archives are preserved privately. All seven Mainnet runtime bindings and Devnet DB/cache/tunnel/hold bindings remained unchanged. [Owner-authorized reset evidence](evidence/devnet-owner-authorized-testing-retirement-2026-12-14.json).

This is an owner-authorized testing reset with historical outcomes unconfirmed, not a clean financial drain or proof of non-payment. The recovery-hold listener remains running as the verified routing rollback. Retirement itself supplied no financial admission.

The fresh namespace has a separate database/role, API/admin credentials and named volume. Explicit migration produced 24 schema tables with zero entities, launches, collections or settlements; the newly published version-2 reward ledger is 146 bytes with no financial rows. An initial redundant root ownership check stopped on permissions because preparation had already assigned the empty volume to UID1000/0700. A reviewed exact-state continuation rechecked the database read-only and published the ledger as that owner without repeating DDL. [Resource bootstrap evidence](evidence/devnet-preview-resource-bootstrap-2026-12-14.json).

The app and gateway now run immutable source `f5dac76fc200c3eb61eeefd25fb047069378bbbf`; the agency slot contains only an idle reservation process with no business mounts, workers or heartbeat. The other three legacy financial roles remain stopped. Actual credentials, storage, images and all six explicit private IP reservations were checked. The private app's configured host forwarding is inactive on its internal network, so private HTTP verification used its container namespace without changing that network. [Private deployment checks](evidence/devnet-private-preview-start-2026-12-14.json).

The public tunnel was switched only after private verification. The deployment host's public HTTP client received403, which triggered a verified rollback; the browser could reach the hold normally. A separate exact-state switch then used actual browser acceptance: health200, readiness503, unsafe admin GET503 and auth POST503, all identifying the new preview and admission false. Post-browser inspection again confirmed all seven Mainnet bindings unchanged. The hold rollback was both configuration-validated and exercised. Home's read-only label, gold headings and page overflow were checked at390/1280px; this is no populated or connected financial-flow certificate. Browser verification also found repeated disabled WebSocket/RPC attempts; commit `d6a7ef46` corrects client startup and passes two compiled-mode regressions, but that correction is not yet deployed. [Public deployment evidence](evidence/devnet-public-preview-deployment-2026-12-14.json).

## Backup and restore evidence

At 01:29 UTC, a new private logical PostgreSQL backup and exact reward FILE were captured while all six paused identities remained unchanged. The FILE SHA-256 remained `2fe31f01731dfa22c68967c2f105eb1e3a368b6dd4289ed668063952e7c2cd6c`; its 16,570,588 bytes and 7,761 schedule rows are preserved. Both backup files were copied privately and hash-verified; raw records/credentials were not published.

An actual disposable PostgreSQL restore with networking disabled matched sorted row-JSON SHA-256 and counts for **all 28 public tables / 19,729 rows**. The first restore attempt failed and remains separately recorded; its cause was not established. The later successful attempt is independent evidence. This proves the stated database/FILE backup integrity, not native finality, complete job coverage or safe old-process retirement. [Restore evidence](evidence/devnet-first-restore-2026-12-14.json).

All six services' currently retained Docker logs were also copied privately and hash-verified (4,956,772 bytes total), with all paused identities unchanged. Private Windows ACLs were read back: only the current user, SYSTEM and Administrators are allowed. Rotation and unlogged work remain possible; these logs are not a complete accepted-work census. [Sanitized preservation metadata](evidence/devnet-first-log-preservation-2026-12-14.json).

After retirement, a second isolated PostgreSQL restore again matched **all 28 tables / 19,729 rows**, with zero differences, and the reward FILE retained its original hash and size. [Post-retirement restore](evidence/devnet-post-retirement-restore-2026-12-14.json). A bounded read-only lookup also retrieved all 32 selected signature-only originals with valid signatures and matching finalized status; economic attribution and pre-send archival acknowledgement were not certified. [Retrieval scope](evidence/devnet-first-native-retrieval-2026-12-14.json).

## Validation

- Six focused files: **77/77 passed**, no failures/skips, including original retention, budget concurrency/context, unavailable paired paths and browser Storage boundaries.
- Current-source native Linux run: **93/93 passed**, no failures/skips, including the focused cases and real lifecycle/recovery signals. Source/dependency image qualifications remain explicit; this is not a production custody certificate.
- Syntax: 2,026 JavaScript files. Source budget: 2,331 maintained files. CSS budgets and both Devnet/Mainnet browser production builds passed. No service was deployed by these builds.
- All 1,805 previous required security cases remain registered. The complete final security run passed **1,933/1,933 cases**, including all **1,850 required cases across 289 files**, with no failures or skips. The final paired client checks additionally passed 33/33 across five files.
- Previously verified `559b6e26` Mainnet library source remains undeployed; its own 1,888-case security / 37-case PG evidence does not certify these later Devnet changes.

[Exact local source hashes and check scope](evidence/devnet-first-fixes-2026-12-14.json) distinguish the native backend snapshot from later portable client checks. Local file-byte hashes are evidence for the tested worktree snapshot, not a deployed immutable release identity.

The subsequent restrictive-preview source passed **1,943/1,943 security cases**, all **1,860 required cases in 290 files**, without failures/skips. Its separate network-none Linux run passed **53/53**. Both literal Devnet clusters and API-only mode are required; custody/signer configuration, mutating HTTP methods, unsafe GET actions and WebSocket/CONNECT transport are refused, financial/email services are not started, and readiness/admission remain false. This is source evidence for staged availability, not completed financial functionality. [Preview source evidence](evidence/devnet-reset-preview-source-2026-12-14.json).

## Gates still open before Mainnet readiness

1. Finish client preview retry correction and remaining nonfinancial checks. Fresh storage/credentials, immutable preview deployment, six reservation proofs and exercised hold routing are established; auth/admin and financial acceptance remain unavailable in the restrictive preview.
2. Generation admission for genuinely new sources before financial workers/signers are enabled. Empty off-chain stores do not reset old on-chain vaults; the testing reset does not rearm consumed QA authorities or increase spending caps.
3. Full paired journal/transaction-local receipt verifier and genuine paired payment/recovery acceptance. A503 safety gate is not a completed flow.
4. Actual owner X/new-wallet/admin negative journeys; current-policy ordinary-day Daily/holder rewards; genuine community/scale/history evidence; curve/AMM accepted-send recovery; financial restore with uncertain originals, rotation, complete host recovery and endurance.
5. Only after Devnet closeout: Mainnet application integration, exact executable/custody/guardian/economic admission, complete funding packet and all 14 selected-program live cases.

The [Devnet-first plan](superpowers/plans/2026-12-14-devnet-first-recovery.md) and [source-bound recovery prerequisites](devnet-first-recovery-prerequisites-2026-12-14.md) govern the next work. Closed owner Quick Buy, positive admin withdrawal, 17 historical Daily payouts and consumed bootstrap cases remain closed.
