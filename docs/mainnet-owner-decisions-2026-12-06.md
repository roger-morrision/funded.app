# Mainnet owner decisions — 6 December 2026

Recorded from the owner's answers in a Claude Code session. These are policy
decisions for the ExUNA program release. They do not authorize deployment,
signing or spending; deployment still needs its own explicit approval with the
exact binary, payer and refreshed quote.

| Topic | Decision |
|---|---|
| Deployment spending cap | **15 SOL total** (15,000,000,000 lamports): program/ProgramData rent (~5.85 SOL for the current ~1.15 MB ELF), the temporary Loader-v3 buffer (~5.85 SOL, refunded at finalization), fees, initialization, the 3 SOL operating reserve and a capped canary. The payer `E9tQpKSi29HczaYdJKbiPLf2uhYEbNhq19muExsRdmgL` is funded by the owner. The repository plan keeps `maximumTotalSpendLamports: null` by design (`scripts/prepare-mainnet-config.mjs` refuses a stored cap); supply this cap at the deployment approval step. |
| F-04 / F-07 reward trust | **Accepted for launch.** The hot signing key can choose reward roots and recipients; controls are the review delay, guardian cancellation and capped amounts. No on-chain economic validation is added for launch. Revisit after launch. |
| F-05 recovery | **Program stays upgradeable.** Upgrade authority `5ThgFz4yFPX6fQ8mdaPjtKXeYYA6RwEMjkC2vaPMA6oi` is kept offline and is not renounced until a pause/operator-loss recovery path is designed and reviewed. |
| Primary mint | **`7R4MP6VX7n3RMNhL9zsk5Zu5ibZvwq8npUYnRq7epump`** with PumpSwap pool `58XqWPXDGp3GfU9DAFxs8C1GJwTLdHdQhJRofAF5yWTV`, as in `config/mainnet-deployment-plan.json`. The nonprogram site keeps `Bv1a7c…BMmr` until program activation switches it. Refresh pool ownership, flags and reserves before signing. |

Still open: F-08 remainder destination and F-10 referral delegation (no change
for launch unless decided otherwise), the four null treasury signer references,
operational signer admission on the server, independent review of the exact
rebuilt ELF, deployment, and the 14 live acceptance cases.

## Correction after the independent review (7 December 2026)

`docs/reviews/mainnet-independent-review-2026-12-07.md` (P2-2) found that the F-04
row above overstates the controls. **Reward cycles have no amount cap on-chain**: a
cycle is bounded only by the reward vault's uncommitted balance, and reward
commitments are exempt from the daily cap. The actual controls are:

- a **1-hour review delay** before a committed reward cycle can be paid (down from
  24 hours in the previously reviewed candidate); and
- **guardian cancellation or pause** during that hour.

The F-04/F-07 acceptance itself is unchanged.

**Guardian cover (owner decision, 7 December 2026):** automatic, on the server. A
separate guardian-watch container holds a new guardian key
`7RH4Wdmj5Z6ixiKJgcTdxnPPyqmE6m2vt6uio6naFxNZ`. It cancels any reward cycle the app did
not record, pauses the protocol and emails the admin. The previous offline guardian
`Dmf2…QHQQ` is retired. See `docs/mainnet-guardian-watch.md`.

P2-1 (snapshot approvals need the upgrade authority) is handled by keeping that key
offline: see `docs/mainnet-community-snapshot-approval.md`.
