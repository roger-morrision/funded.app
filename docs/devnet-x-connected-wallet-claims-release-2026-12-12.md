# Devnet X rewards to the connected wallet

Deployed and verified on 12 December 2026. An authenticated X owner can receive a new, unbound X reward in the currently connected wallet after proving ownership of that wallet. The receiving wallet need not be the profile's primary wallet or the payer of an earlier fully finalized vault-funding transfer. Historical funding costs remain attributed to their original payer.

- PR: [#53](https://github.com/roger-morrision/funded.app/pull/53), merged as `89299d2608d260828463ec34faadb9811aa7849f`.
- Deployed source: `c4e0b4a9bfe116be206fc191587f406bb7820b65`; its complete Git tree equals the merge commit's tree.
- Image: `sha256:933f33b8da6b67f6ce01d920a198305726eef7f11b540a875cca61a2a22aa343`.
- Final runtime observation: `2026-12-12T01:46:44Z`, nine running services, eight configured healthy checks, zero restarts.

## Behavior and recovery

Requests, polls and approval relays capture the receiving wallet. The server checks it against the independently signed wallet session before claim preparation. Changing wallets stops obsolete prompts and relays. Fresh funding rechecks the originating X and wallet sessions and selected claim eligibility before signing and submission, with an eligibility check inside the durable reservation update. The asynchronous signer/RPC boundary cannot revoke a signature already produced; a late change preserves the complete signed original before stopping further transport.

Native funding originals survive background and legacy recovery. Mixed-case batch members retain their saved identity, and combined claims can fund or reconcile one remaining source before binding the payout. Foreign funding history must have matching finalized native originals and proofs. Ambiguous foreign wallet-paid legacy history remains blocked; same-wallet and authority-paid legacy recovery retains conservative fee coverage. Globally paid sources cannot be paid again to another wallet.

## Verification

- [Full CI](https://github.com/roger-morrision/funded.app/actions/runs/48913669646): 1,600/1,600 security cases and all 1,516 required cases passed, with no failures, skips or todos. Application checks, native Linux checks, build/manifest and container checks passed.
- Independent review approved the X changes; 154 focused cases passed. The final scoped re-review independently passed 18 route/journey cases, including late session revocation, competing bindings, exact signed-wire retention, lost-ACK recovery and paid-receipt replay.
- Nine populated claim browser cases and two latest-main call-display cases passed in isolated local browsers. The review included existing framing, touch targets and overflow checks at 320, 390, 900 and 1280 pixels.
- Six live public-page checks passed across desktop/mobile Rewards, Explore and Portfolio. Four public endpoints returned HTTP 200; the public build ID and source digest matched the running image, with Devnet enabled and Mainnet disabled.
- All 2,978 staged Git blobs and 1,047 included runtime source files matched the release. Mainnet's seven container identities and four retained Devnet infrastructure identities were unchanged.
- The three saved owner approval records retained identical hashes. A bounded SELECT-only survey still found one consistent wallet-approved native context, no full original, and no ambiguous unpaid foreign legacy rows. This survey is metadata evidence, not a new native payout proof.

## Remaining owner actions

Refresh the Devnet app, connect the intended receiving wallet, sign in with the owning X account and approve an eligible new claim. The owner must perform that live wallet approval; fixtures and deployment checks do not establish a completed owner payout.

Existing prepared, approved, signed or pending claims retain their original receiving-wallet bindings. Moving the saved pending claim to another wallet remains outside this release while the owner's retirement/migration policy choice is unanswered. Never replace its signed original, repeat a paid entitlement or infer a successful payment from pending status.

No Mainnet runtime, configuration, database or financial action was performed. Historical QA funding and the 17 previously completed Daily payouts were not repeated. CodeGraph/CCE commands were unavailable, so navigation used focused repository search; no index was created or tooling installed.
