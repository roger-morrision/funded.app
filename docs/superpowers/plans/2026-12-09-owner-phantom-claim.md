# Owner Phantom Claim Implementation Plan

> **For agentic workers:** Use superpowers:executing-plans or subagent-driven-development task by task. Preserve the current Devnet baseline and original financial identities.

**Goal:** Diagnose the real owner's rejected Phantom claim, correct the evidenced cause, and show the token symbol alongside its full mint on the phone review.

**Architecture:** Keep wallet-first signing and the payout API's independent validation. First distinguish message changes, invalid wallet signatures and unexpected co-signatures; the existing relay currently reports every claim-validation failure as a missing additional signature. Add known token metadata to the existing review summary without changing signed bytes. Do not relax transaction validation on an unproved hypothesis.

**Tech Stack:** Existing JavaScript mobile relay, Solana web3, Node tests and Playwright browser checks.

## Constraints

- Devnet only; current runtime is `33c6270b`. Preserve Mainnet containers and durable payout records.
- Never load the owner's private key, add an authority signature in the mobile relay, or broadcast a replacement for an uncertain original.
- The first live attempt was rejected by the relay at 06:10:29/06:10:41 UTC; post-rejection payout inventory must remain checked before retry.
- Known symbols are display metadata. Preserve the complete mint, exact amount and recipient; use textContent and honest missing metadata.

## Tasks

- [x] Add failing regressions distinguishing changed claim instructions/blockhash/payer, a missing or invalid wallet signature and an unexpected authority signature. Verify rejected responses leave the relay pending and cannot submit.
- [x] Make the smallest diagnostic classification change in `phantom-mobile-crypto.js` and `server/mobile-wallet-relay.mjs`; retain all existing rejection conditions and record only safe instruction differences.
- [x] Add known symbol metadata in `src/features/shared/wallet-claim.js`, validate optional symbols in the relay, and render the symbol alongside the full mint in `server/trade-signer-page.mjs`.
- [x] Run focused handoff/crypto/browser checks, independent review, exact committed-source checks and deploy within the existing authorized scope.
- [x] Fix the evidenced cold-load Creator fees gate: load wallet claim controls when X is disconnected, refresh after wallet restoration, and preserve their mount across workspace renders. Verify the actual startup/controller path before the next owner retry.
- [ ] Reproduce the owner request with the classified result. Correct only its evidenced cause, with a failing regression and independent review before deployment.
- [ ] Have the owner approve the final request and independently verify its original finalized receipt, exact wallet/vault/fee deltas and replay behavior. Do not label a diagnostic deployment or QA signature as owner payout acceptance.

## Diagnostic and UI checkpoint

The diagnostic regressions failed with the old generic code and pass with the classified errors; the optional symbol boundary also passed RED/GREEN. All original exact-message, payer, blockhash, wallet-signature and no-other-signature guards remain in force. Independent review found no change to accepted claim transactions. The strict payout API remains untouched. Fourteen claim-boundary cases are now explicitly required by the security inventory.

The symbol change passed six focused handoff/browser tests and 28 computed-style cases at 320/390/900/1280px, preserving full mint visibility and signed message bytes. The old rejected QR expired and was closed through the UI; the full 2,448,848 lamports remained unclaimed. Post-rejection inventory at 06:13:51 UTC had two finalized creator allocations and zero payout-attempt rows.

The actual phone-side failure cause is still unknown. An exact committed-33c offline reproduction accepts the intentionally absent authority signature; multiple different mutations reproduce the old generic error. Do not label any of those mutations as the real owner's cause without the next classified result. CCE tooling is unavailable in this session; discovery used targeted repository reads and independent focused review.

## Deployed diagnostic checkpoint

Release `d1bc73a33172db0bc7da82c365bb59c07ae7296b` is deployed from `/opt/funded-vip-devnet/d1bc73a3-ui-flows/compose.json`. The exact committed export passed 973 root tests and 925 security cases (all 883 required), with no failures or skips, syntax checks on 1,724 JavaScript files, source limits for 2,016 maintained files, the production build and unchanged CSS budgets. The public audit verified all 39 settlements at 06:40:46 UTC; all monitored services became healthy with zero restarts, and seven Mainnet containers retained their IDs and start times.

A fresh browser reload then exposed an existing cold-load gate: creator controls were refreshed only through the authenticated X path. With X disconnected, the Creator fees section contained its intro and Portfolio link but no claim/sign-in panel, even after normal Portfolio-to-Rewards navigation. The next owner request is held until this rendering path is corrected. The diagnostic release did not relax claim validation and has not established the physical Phantom rejection cause.

The cold-load fix passed its reproducing RED cases and all 14 focused Creator/Rewards cleanup browser checks, including both wallet restoration orders, repeated renders, disconnect cleanup and 320/390/900/1280px. Independent review also exercised actual runtime registration: the new wallet refresh method is installed before startup, its listener is registered once, and wallet-authenticated events do not recurse through reward-identity-change. Existing wallet/provider/version guards remain intact. Exact-source release validation and live rollout follow this checkpoint.

## Live cold-load checkpoint

Release `6e761138bf92a7294f270fd2b504f5d6c21fda09` is deployed from `/opt/funded-vip-devnet/6e761138-ui-flows/compose.json`, image `sha256:19fc84f90d3ad8abdca9e513f5aa664b05be9611550a538637cedaefbed6c679`. Exact committed source passed 975 root tests with four workers, 925 security cases (all 883 required), syntax/source limits, build and unchanged CSS budgets; no failures or skips in the final runs. The initial parallel root run failed the existing lock timing counter; that unchanged case passed in isolation and the full bounded-concurrency rerun passed. Initial and final logs are retained.

The actual Rewards page was freshly reloaded on this release with X disconnected. Creator fees loaded for the authenticated 2act wallet and the TEST1 claim button was visible and enabled for exactly 2,448,848 lamports. The seven Mainnet containers retained their IDs and start times. The current public settlement audit is being observed separately. This verifies the cold-load fix, not an owner payout; the next physical Phantom transaction approval and its classified outcome remain pending.
