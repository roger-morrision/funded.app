# Devnet main integration release — 12 December 2026

[funded.vip](https://funded.vip) runs merged source `55d636a67aa381c75e6ed02001dab7b18d317514` in image `sha256:75f63b1cd0a17cfb6367a8001119396f4e696553bc1e6d66d5e7b7c73585255d`. At **11:40:53 Bangkok time**, public status was operational, V3 launch readiness was **true**, and the public finalized WebSocket snapshot passed. All four app/worker roles were updated to the same build. [Evidence](evidence/devnet-main-integration-release-2026-12-12.json).

## Verification

- **1,568 root tests** and **1,637 security cases**, including all **1,553 required cases**, passed with zero failures or skips. Hosted application and Docker checks passed on the deployed revision.
- The actual image matched **2,924 source files**, passed a network-disabled read-only module import and **41 focused tests**. Local syntax, source-size and CSS checks, the production build and the clean public release manifest passed.
- **10 deployed desktop/mobile cases** passed: live Home and Rewards plus controlled Portfolio navigation, service-outage handling and optional-module recovery. These checks do not establish wallet signing or native payout acceptance.
- The real provider probe observed two increasing finalized Clock slots; the public feed had 450 subscriptions and zero reconciliation failures in this observation.
- All four updated roles were healthy. Their runtime environment (apart from build identity), credential/data mounts and financial policies were preserved. Five retained Devnet services and all seven Mainnet services matched the retry baseline. A separate active chat may independently deploy its own feed-speed work.

## Rollout correction and rollback

The first simultaneous app/worker start failed the collector health gate and automatically restored the predecessor. A read-only diagnostic of the restored collector reproduced an initial fetch failure followed by degraded progress, even while scanning with zero current settlement errors. The successful retry started the app first, waited for both buyback workers, then started the collector. Its first health check passed. No health criterion or shutdown policy was relaxed.

The final private candidate, rollback configuration, image proof and logs are retained under `/opt/richpad/devnet-main-integration-20261212-55d636a6-retry1`. The original tip was `/opt/richpad/onchain-feed-stability-20261212/devnet/compose.candidate.json`; the retry refreshed from the running rollback tip `/opt/richpad/devnet-main-integration-20261212-55d636a6/devnet/compose.rollback.json`. Future releases must resolve the current live configuration and retain the repaired gateway and independent tunnel network. The historical activation helper accepts an older directory layout; do not feed it a remembered configuration.

## Remaining acceptance

This deployment fixes the stale agency-worker build/readiness mismatch and makes the merged application available for owner testing. It does not close every financial acceptance item.

1. Hard-refresh funded.vip and personally complete the X claim with the intended receiving wallet and X identity. Verify every setup/funding/payout fee, final native payout and whole-claim net. No owner approval or payout was performed by this release.
2. Complete the admitted live recovery boundaries, genuine recipient scale/history/funding evidence, current-policy full-day Daily observation and standalone claim positive journey. Historical source and dual-archive limits retain their original scope; no replacement funding or history is implied.
3. The generic `/api/readiness` endpoint remains **configuration-only** and reports `productionRpc` and `marketProvider` absent from its inventory. This is separate from the observed operational network, active feed and V3 launch readiness; it is not a complete settlement or production activation certificate.

Use the [existing acceptance matrix](devnet-mainnet-remaining-acceptance-2026-12-10.md) for the detailed historical qualifications. Mainnet financial activation was outside this release.

## Repository cleanup

Completed work was merged and pushed to main. Six merged branches and two idle worktree registrations were removed; no open PRs remained. Local notes, scratch work and test evidence were moved to an external recovery directory before cleanup. Windows still holds one now-empty old directory open. The active feed-speed worktree and its newer branches were retained; that separate work is outside this frozen release.
