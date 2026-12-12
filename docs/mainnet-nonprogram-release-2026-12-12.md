# Mainnet non-program application release — 12 December 2026

The owner-authorized release is live at **https://richpad.fun**, running application revision `f6579150ddf3be38512eabe1fac67288f5959305` in image `sha256:7166f3950e9f764668877b0f8db4ec6a3ecee689e7e6902bcfe09254c30f0a1e`. Activation completed at **08:51:51 Bangkok time**. Only the app and RPC gateway were replaced. The five retained Mainnet infrastructure/program-preparation containers and all captured Devnet containers were unchanged. No program deployment, initialization or activation was performed.

## Owner testing

| Flow | Scope available in this release |
|---|---|
| Listing | Existing Mainnet listing quote and owner-approved token-burn journey at `/#list` |
| Boosting | Existing paid SOL boost packages on token pages; package pricing and destination configuration retained |
| Trading / Quick Buy | Existing supported external trading routes and native-wallet approvals; remote mobile relay Quick Buy remains unsupported |
| Referrals | Referral links, first-touch attribution and wallet identity. **Trade-referral commission accrual/payout remains Devnet-only and disabled on Mainnet.** |
| Purchase calls | Purchase amounts and sharing views; entry MC/P&L remains unavailable where the receipt lacks historical reserve-ratio evidence |

The agent submitted no financial transaction. Owner-signed listing burns, boost payments, buy/sell, Quick Buy and signed purchase-call journeys still need their actual finalized receipts and debit/credit/fee accounting. Existing Devnet owner acceptances do not establish these Mainnet journeys.

## Verification and preservation

- Root tests: **1,435 passed**, zero failures/skips. Focused Mainnet/site/referral/listing/boost/Quick Buy/purchase-call checks: **43 passed**. Exact-revision hosted CI: **1,540 security cases passed**, including all **1,476 required cases**; application and Docker jobs passed. Actual candidate-runtime offline checks: **27 passed**.
- Syntax, source-size, CSS budgets and the Mainnet browser build passed. All **2,974 staged Git blobs**, **1,061 shipped runtime/config files**, the independently computed browser digest, public HTML and all **24 entry assets** were verified. Windows archive line endings were reconstructed only when the resulting bytes matched their exact committed Git blob hashes.
- The existing Node 24 base advanced from **24.23.0 to 24.24.0**, with the actual executable version checked. Image metadata changed only for build ID and Node version. Full Compose structure, service environment overrides, mounts, secret references, dependencies, ports and economic policy were preserved except the two app/gateway images and build IDs.
- A consistent preflight backup was restored in disposable, network-disabled PostgreSQL. Candidate schema initialization and ledger reads preserved all original columns/rows across **24 tables / 1,360 rows**. Both test containers and their owned socket volume were removed. A separate fresh backup was taken under the release lock immediately before switching.
- Published fee policy/revision/hash, mint, fee recipient, **100 bps** trade fee, blank router/pool and boost pricing were preserved. Program activation remains false and internal financial payout workers remain gated on Mainnet.
- The release lock was checked by inode before and after acquisition and before mutation. Rollback acceptance checks cover predecessor image/build identity, configuration, runtime bindings, economics and health. Promotion required nonce-bound public HTTPS acceptance while rollback protection remained active.
- Deployed desktop/mobile full smoke: **77 passed**, **4 local-wallet prerequisite skips**, **one desktop leaderboard initial-render timeout** and zero flakes. That exact case passed on an unchanged-source follow-up. The earlier local review had 74 passes, four local-wallet skips and four upstream-503 failures; focused unchanged-source follow-ups covered every original failure. Those runs are not presented as one unchanged green full run.

## Retained recovery and limits

The previous `e1ec3679` image, original Compose chain, fresh backups and exact release evidence remain on the server. The accepted overlay is `/opt/richpad/mainnet/f6579150ddf3be38512eabe1fac67288f5959305-nonprogram-20261212/compose.override.json`. A later rollback after owner activity requires preserving and reconciling any new financial originals; this deployment does not close accepted-send or financial restore/recovery acceptance.

The selected on-chain program remains unadmitted and its 14 live financial acceptance cases are unchanged. Automatic Mainnet trading-referral commissions remain disabled. On-chain-feed and connected-wallet-X code outside the frozen `f6579150` revision is excluded.

[Machine-readable evidence](evidence/mainnet-nonprogram-release-2026-12-12.json) · [Exact-source hosted CI](https://github.com/roger-morrision/funded.app/actions/runs/48912360249) · [Remaining acceptance ledger](devnet-mainnet-remaining-acceptance-2026-12-10.md)
