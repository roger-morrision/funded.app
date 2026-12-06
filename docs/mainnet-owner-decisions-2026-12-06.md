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
