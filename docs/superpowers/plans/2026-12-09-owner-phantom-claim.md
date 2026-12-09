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
- [ ] Run focused handoff/crypto/browser checks, independent review, exact committed-source checks and deploy within the existing authorized scope.
- [ ] Reproduce the owner request with the classified result. Correct only its evidenced cause, with a failing regression and independent review before deployment.
- [ ] Have the owner approve the final request and independently verify its original finalized receipt, exact wallet/vault/fee deltas and replay behavior. Do not label a diagnostic deployment or QA signature as owner payout acceptance.

## Diagnostic and UI checkpoint

The diagnostic regressions failed with the old generic code and pass with the classified errors; the optional symbol boundary also passed RED/GREEN. All original exact-message, payer, blockhash, wallet-signature and no-other-signature guards remain in force. Independent review found no change to accepted claim transactions. The strict payout API remains untouched. Fourteen claim-boundary cases are now explicitly required by the security inventory.

The symbol change passed six focused handoff/browser tests and 28 computed-style cases at 320/390/900/1280px, preserving full mint visibility and signed message bytes. The old rejected QR expired and was closed through the UI; the full 2,448,848 lamports remained unclaimed. Post-rejection inventory at 06:13:51 UTC had two finalized creator allocations and zero payout-attempt rows.

The actual phone-side failure cause is still unknown. An exact committed-33c offline reproduction accepts the intentionally absent authority signature; multiple different mutations reproduce the old generic error. Do not label any of those mutations as the real owner's cause without the next classified result. CCE tooling is unavailable in this session; discovery used targeted repository reads and independent focused review.
