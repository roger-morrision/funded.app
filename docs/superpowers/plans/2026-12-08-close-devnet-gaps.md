# Close remaining Devnet gaps

> **For agentic workers:** Use executing-plans or subagent-driven-development for the independently owned tasks.

**Goal:** Fix the thirteen explicitly listed Devnet issues and expand real acceptance evidence without mislabelling observations or historical transactions as fresh execution.

**Architecture:** Preserve the deployed financial rules, immutable quotes and journals. Correct settlement inventory classification with strict exclusion of genuine zero-fee attempts. Consolidate CSS without changing cascade or budgets. Extend existing bounded public-API QA and production-worker verification tools; use the owner's genuine sessions for X/admin journeys.

**Tech stack:** Existing Node 24, Solana Devnet, PostgreSQL, Vite, Playwright and Docker Compose tooling.

**Spec:** The thirteen-item remaining-issues list in this conversation, together with `docs/evidence/devnet-acceptance-2026-12-08.json` and `docs/evidence/app-trading-fee-referrals-deployed-2026-12-08.json`.

## Constraints and review focus

- Devnet only; preserve the current compose tip and all Mainnet containers.
- Never fabricate oracle evidence, change historical bonus windows or weaken finality and payout proofs.
- Never replace an uncertain signed financial attempt; journal and reconcile its original identity.
- Keep exact amounts, array ordering and first-touch attribution bound across PostgreSQL persistence.
- Owner account, wallet and email steps remain genuine owner actions; prepare checks without impersonating the owner.
- Do not raise CSS budgets or relax visual requirements to produce a passing check.

## Execution

- [ ] Settlement inventory: red/green regressions, strict shared scope, deployed 35/35 funded-collection verification.
- [x] CSS budget: consolidate an owning stylesheet, reuse matching tokens, computed-style and responsive checks, build.
- [x] Paired referral acceptance: locate funded QA quote asset and pool; execute bounded buy/sell and six L1–L3 claims; prove actual token deltas and replay. All temporary balances refunded and empty token accounts closed.
- [x] Historical quote-price coverage: assess supported live quote assets and approved immutable feeds. The current supported assets have SOL/USDC coverage; retain explicit unknown-price failures for future unsupported assets.
- [ ] Fresh holder/protocol/buyback lifecycle: choose controlled QA sources, execute bounded actual flows and independent receipt proofs.
- [ ] Daily bonus: execute a naturally completed approved QA window using production scoring and payout machinery, retaining original timestamps and funding identity.
- [ ] Dedicated airdrop harness: add positive real allocation/delivery proofs through the genuine community lifecycle.
- [ ] Worker recovery/adversarial matrix: exercise production worker code with durable pending attempts, duplicate/timeout/crash boundaries and exact same-signature reconciliation; isolate shared schedules from fault injection.
- [ ] X/admin: owner completes fresh authentication, bounded financial journey and negative/replay checks.
- [ ] Independent review, current source/build/security/browser checks, committed Devnet release and post-deploy verification.
- [ ] Record exact evidence and any prerequisites that still require the owner or external state.

## Verified release checkpoint

`5d8178a621220ff040531c2bbc45f95e69303d0d` is deployed from `/opt/funded-vip-devnet/5d8178a6-ui-flows/compose.json`. Its isolated committed-source export passed 728 root tests, 682 security checks, the production build and unchanged CSS budgets. All seven Mainnet containers retained IDs and start times.

The responsive reward details, artwork and navigation fixes are included, along with configured-pool RICH Quick Buy. Live Rewards checks at 320/390px showed complete exact amounts, no overflow and the claim-all note below its button. Generic EWAF3V quotes succeeded for all three Quick Buy amounts; the owner's final approval path still needs their action.

Real isolated production-scheduler SOL and USDC payouts passed lost-acknowledgement, child-process kill, recovery-read timeout, same-signature reconciliation and duplicate recovery. This covers selected legacy receipts, not all automatic bitmap/batching or container failures.

The fresh native buy finalized once. Its subsequent collection stopped on a second zero-fee guard inside the service, which is being corrected; do not repeat the buy. The bonus helper remains unapplied pending review fixes. See `docs/evidence/devnet-fixes-deployed-2026-12-08.json` for public signatures and exact limits.

Follow-up `3aac70c4e94bd238f58913a68648092ce14cbf82` is deployed from `/opt/funded-vip-devnet/3aac70c4-ui-flows/compose.json`. Its isolated source passed 738 root tests and 690 security checks. The inner service guard, collection-proof checkpoint and Quick Buy preparation feedback are included. The original native buy's positive collection and settlement have now finalized. A distinct 0.001 SOL trade supplied a real fee receipt in that settlement's actual 07:45–07:50 window, with aggregate buy debits below the original 0.12 SOL envelope. Holder/protocol receipts, the reviewed bonus helper and owner journeys remain in progress. The fee collector's previous completed cycle retained one concurrent settlement409; its exact source is reconciled, and the next clean cycle is being checked.
