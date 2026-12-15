# Funded product source migration to V3 - 15 December 2026

The maintained product source now uses protected, agency and token V3 paths. This source migration does not deploy the app or either on-chain program, approve a new release, or complete genuine Devnet/Mainnet acceptance.

## Removed product paths

Removed Funded V2 router derivation/layout/ledger/settlement builders, unused fee/reward accounting projections, old payment discovery, generic legacy SOL payout helpers and workers, dormant claim mutation and fee-activity APIs, and obsolete provisioning/repair/retirement commands. Historical database buckets, receipts, archives and read-only receipt backfill remain intact. Retired public actions retain unavailable responses instead of executing older handlers.

The contract removes initialize_mint, migrate_mint_fee_ledger, settle, settle_mint, recover_mint_wrapped_sol and repair_header. Explicit Devnet V3 or Mainnet V3 build selection is required. Current V3 account layouts, seeds, economics, global authority header and numeric error slots remain stable. Authority rotation rejects remaining accounts before mutation.

## Current consumers

Client policies require explicit V3 scope and canonical V3 PDA/bump. Current account and timing projections exclude old launch/source scopes. Payment history verifies current native source funding, custody, frozen manifest and exact payout receipts, including bitmap, reclaimed and retained wallet-paid originals. Current branded monetary history never promotes durable JSON hints to native facts after restart. Native RPC unavailability remains partial or unknown; original records remain preserved.

Operator monetary analytics use a separate branded native V3 evidence reader and actual produced payment history. It verifies the expected deployed program bytes and current collection/settlement accounts and reconstructs allocations. Historical balance-delta receipt views cannot supply these monetary totals. Reads retain the 128-collection/four-task/30-second dispatch bounds and explicit stop/drain ownership.

## Retained version names

- Pump createV2/buyV2/sellV2, creator-fee and migration APIs are external current ABI names used by V3.
- External provider /v2 URLs and OCI manifest versions retain their actual protocol names.
- Current isolation/identity/reward-ledger/community-delivery/scoring/storage/cache schemas version independently from Funded product versions.
- FUNDFEE1 and funded-fee-router-v1 identify the shared global authority header still used by V3. Reserved contract error slots preserve numeric ABI.
- Exact archived V2 bytes remain only in reviewed negative tests, immutable histories and historical documents.

The maintained source gate and physical-writer census supplement call-path review; neither proves arbitrary dynamic code safe or completes unverified product families. New QA artifact manifests explicitly remain unreviewed and grant no financial admission. Final exact source, tests, artifacts and qualification limits are recorded in the accompanying evidence packet.

Remaining broader work includes the full private new-launch/browser handoff, other family producers, genuine Devnet owner/funding/custody acceptance, provider/operations evidence and all Mainnet acceptance gates.


Operator closure also removes the obsolete global settlement CLI, hardcoded upgrade helper and old X-claim setup/resume command. Current Devnet operator tools require explicit `FUNDED_V3_FEE_ROUTER_PROGRAM_ID` selection for a supported V3 program before key input or RPC. Source regression coverage includes Python/operator helpers and rejects consumers of the retired settlement API; its exact unavailable HTTP tombstone remains pinned.


## Final verification

The final raw-Git snapshot passed 2,380/2,380 security tests (all 2,297 required cases across 371 files) and 98/98 isolated custody tests (all 92 required), with zero failures, skips or todos. Linux API entrypoint checks (6/6) and both browser builds passed. Syntax checks for 2,106 files, source budgets for 2,402 files and unchanged CSS budgets passed. The maintained source gate scanned 1,647 files with no legacy-product errors; the writer census passed at 373 sites/176 context pins, 142 still semantically unverified.

Fresh exact-source VM suites passed 35 Devnet and 52 Mainnet-fixture tests with zero failures; nine external snapshot replays remain ignored. Offline production integration passed all 176 required cases, with 180 passes and one existing nonrequired Windows platform skip. Counts overlap and are not a combined release total. [Exact evidence](evidence/funded-v3-only-migration-2026-12-15.json) preserves the original diagnostic failures and source/archive qualification boundaries.
