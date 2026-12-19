# richpad.fun nonprogram site release

This is a site release for the existing `richpad-mainnet` service. It does not deploy, configure, or activate the ExUNA fee router. `scripts/mainnet-nonprogram-site-plan.mjs` is a local dry-run gate; its output is deliberately non-executable. Use it only after collecting fresh sanitized current and candidate inventories from the actual host and reviewing the full Compose diff.

## Observed baseline, 2026-11-23 UTC review

A read-only SSH connection verified the pinned host key SHA-256 `rna20wBNgnP7jYSds0yKGi2ZneaucciLyIVTBTazsfo`. The live Compose project was `richpad-mainnet`. `app` and `rpc-gateway` were healthy on image `sha256:a1113d1f1401673716f52536b25d4886907c3ed903ea1eac0334c5f6c1d5d046`, revision `d5cf43d6c926f8945e1ed06e1d89019e0f432366`. The Compose file `/opt/richpad/mainnet/d5cf43d6c926f8945e1ed06e1d89019e0f432366/compose.json` had SHA-256 `48904c61e99769625dab44074e96dac455d34c40b6b8fc92f8af72ac30c06d2d` and listed `app`, `rpc-gateway`, `db`, `rpc-cache`, `https`. The latter three were healthy on retained images. The existing backup directory contained 13 entries; this count is not a restore proof.

The existing app policy had `FUNDED_MAINNET_NON_PROGRAM_WRITES=true`, `FUNDED_MINT_FEE_ROUTER_ENABLED=false`, `FUNDED_BUYBACK_EXECUTOR_ENABLED=false`, daily bonus and payout disabled, `SOLANA_CLUSTER=mainnet-beta`, `FUNDED_TOKEN_MINT=Bv1a7cEj5aRnJQhMw4kRQqAFesMSd5LwcDnUzq52BMmr`, and trade fee `100` bps. Public `build-settings.json` reported revision `d5cf43d6c926f8945e1ed06e1d89019e0f432366`, frontend SHA-256 `d59cbd153ce631e536c9510ba4cad44441b5b29000c2ee1e6836ceb2ebbc6fea`, the same Bv1 mint, empty router program and funded pool, and Mainnet cluster. These are an observed baseline, not authorization to substitute the later selected `7R4...pump` mint on this already operating nonprogram site.

The two observed environment values `FUNDED_MINT_FEE_ROUTER_ENABLED` and `FUNDED_BUYBACK_EXECUTOR_ENABLED` are inventory data, not application activation gates: neither identifier is consumed by the current `server/` or `src/` code (checked 2026-11-24). Setting them to `false` does not establish that program transactions are blocked. Review the actual worker guards and release-identity checks before activation. `server/network-write-policy.mjs` by itself permits `sendTransaction` when `FUNDED_MAINNET_NON_PROGRAM_WRITES=true` without decoding the target programs; the independent-review gap this previously left (no instruction-level fee-router block) is now closed by `server/rpc-submission-policy.mjs`, which decodes the transaction (including address-lookup-table accounts) and fails closed if the protected program ID or its ProgramData account appears anywhere, and which is wired into all three Mainnet RPC transports (`rpc-gateway.mjs`, `rpc-proxy.mjs`, `rpc-failover.mjs`). See the [independent AI review](reviews/mainnet-independent-review-2026-11-24.md), §2A, for the verification and its remaining limits.

## Release procedure to implement and review before execution

1. Collect fresh current inventories immediately before deployment: finalized genesis, public HTTPS identity and frontend hash, full image digests for all five services, Compose hash, public policy flags, container IDs and health, backup and free-space status. Never capture secret values in a release report.
2. Build a candidate from the exact integrated Git commit with complete source, immutable image digest, revision label, frontend asset hash and Compose file hash. Review its Compose diff. Only the app and RPC gateway image/build identities may change; service definitions, mounts, secrets, policy, ports and dependencies must remain fixed. The current nonprogram mint and fee policy are pinned by this gate.
3. Run the dry-run checker with sanitized `current.json` and `candidate.json`. Inspect the output and independently compare every value to the actual host and build. The checker cannot authenticate its input or prove the candidate image contains the stated source.
4. Retain the old image, Compose file, source and backups. Under an exclusive release lock, compare the remote state again; abort on drift. A separately reviewed executor may switch **only** `app` and `rpc-gateway` with Compose `--no-deps --no-build --pull never`. It must check the Compose exit status. Do not run the historical ignored `tmp/mainnet-deploy/ship.sh`: it uploads secrets, may recreate dependencies, masks Compose failure and prunes old release material.
5. Verify both containers healthy and public HTTPS build revision, frontend hash, cluster, genesis, mint, fee policy and activation state after the switch. On mismatch, preserve the failed candidate and reconcile observed container/image state before restoring the exact retained old revision. Do not trigger worker or financial canaries as part of a site-only switch.

The current code supplies the dry-run gate and procedure, **not** the remote executor or a candidate image. A live release still needs a fresh candidate build, exact current-state capture, reviewed Compose diff, serialized switch/rollback implementation, and independent post-switch checks. Pushing `main` runs repository CI checks; no automatic richpad.fun deployment was established from the checked-in workflow or historical Render configuration.

## Full main release a9299a52 — 17 December 2026

The owner chose a full release of `main` over another overlay hotfix. Live app `8a1ba0b70ce7065e5a42b8da4b544f5a00270997` (image `sha256:a690dc46…3ab0`) was replaced by `a9299a525ef2311d621e9d54a898d91a956aa497` (image `sha256:a739a231789accac02f14cca2145246036ab1d45a5d386f909074c366e3a54a2`). That covers 154 commits; among them, the Quick Buy progress label fix `31f328ed`. The 16 December hotfix branches were merged back into `main` by `a9299a52` without changing any file content. **Only `app` was switched.** `rpc-gateway` stays on `f1dc7a2a` (`sha256:51fa3955…`): its source changes since then apply only to Devnet reset-preview mode.

Pre-release review: the new boot components are inert on Mainnet without their environment selectors. Those components are Devnet app selection and generation admission, the custody runtime, and `createMainnetLaunchApplication`, which needs `FUNDED_MAINNET_LAUNCH_DEPLOYMENT`. The live app sets none of these selectors. Schema changes are additive `CREATE TABLE/INDEX IF NOT EXISTS` only, so rolling back to `8a1ba0b7` is schema-safe. `main` adds `trade-status` to the Mainnet mobile-wallet relay POST allowlist in `server/network-write-policy.mjs`; that path lets Phantom-on-phone Quick Buy poll its status. The bind-mounted host `config/marketing-agency.js` matches the candidate copy (sha256 `183503f2…`). `npm run check` passed. `npm run review:local` reported 78 passed, 6 skipped, 0 failed.

Build: an LF `git -c core.autocrlf=false archive` of `a9299a52` (sha256 `b9b01db6…`) was built on the server with the live Mainnet build arguments (`tmp/mainnet-deploy/build-entrymc-candidate.sh`). Its `build-settings.json` public identity equals live: Mainnet, mint `Bv1a7…`, fee recipient `M1Hf…`, 100 bps, and empty router and pool. Image config differs only in `FUNDED_BUILD_ID`.

Switch: `tmp/mainnet-deploy/switch-a9299a52-app.sh`. It runs under both release locks and has two gates: a drift gate on image, compose label and compose sha256 `1ffcdd81…`, and a resolved-config gate (4 changed lines, image and `FUNDED_BUILD_ID` only). It took a fresh backup, `/opt/richpad/backups/mainnet/richpad-mainnet-20261217T005234Z.dump`, then ran `up -d --no-deps --no-build --pull never app`, which was healthy after 15 s. New compose: `…/20261213T162337250011Z/app.a9299a52…-main-release.private.json`. Record: `/opt/richpad/mainnet/a9299a52…-main-release/final.json`. Of the 7 `richpad-*` containers, only `app` changed, and no `funded-vip-devnet-*` container changed.

Verified after the switch: `/api/status` and `/api/capabilities` report build `a9299a52…` and `mainnet-beta` with `mainnetActivationAuthorized:false`, and `/api/health` reports `ok:true` with mint `Bv1a7…`. V3 launch config and readiness stay `ready:false`, as expected for the nonprogram site. Public `build-settings.json` carries candidate source digest `0518978d…`, and app logs show no errors. `npm run test:smoke` against richpad.fun after the switch: 78 passed, 6 skipped, 0 failed (desktop and mobile).

Rollback (app only):

```bash
docker compose -p richpad-mainnet -f /opt/richpad/readiness-inventory-20261213T094511Z/financial-lifecycle-rollout-plans-v1/mainnet/f1dc7a2aae711a660c7b72b145b3852e5fa6b878/20261213T162337250011Z/app.8a1ba0b70ce7065e5a42b8da4b544f5a00270997-entry-mc-share.private.json \
  up -d --no-deps --no-build --pull never app
```

## Frontend hotfix 97e34440 — 17 December 2026

Post-buy **Call now** now posts the call and then opens the token page; no second Post click is needed there. Hotfix branch `hotfix/post-buy-call-on-a9299a52`: live `a9299a52` plus a cherry-pick of `ea0d499f`, which touches only `src/features/callouts/post-buy-call.js` and `composer-intent.js`. Later `main` commits were not shipped.

Build (`tmp/mainnet-deploy/build-postbuy-call.sh`): reuses the LF source kept at `/opt/richpad/mainnet/a9299a52…-main-release/cand`, and uploads only the two changed files. First it rebuilt `a9299a52` with the live build arguments; that `/app/dist` is byte-identical to live. Candidate image `sha256:163e7d3909909448ce74a89390f0b6456057b3f6044d698039b745854ce463e0` differs from live only in frontend assets, `index.html`, `build-settings.json` and the two source files. `server/` and `node_modules` are unchanged. Image config differs only in build ID and revision label. Public `build-settings.json` differs only in `sourceDigest`, which is now `c7860f8f…`.

Switch (`tmp/mainnet-deploy/switch-97e34440-app.sh`): it used the same locks and gates as the a9299a52 switch, against the current compose sha256 `f537cb5f…`. The resolved-config diff was 4 lines (image and `FUNDED_BUILD_ID`). Backup: `/opt/richpad/backups/mainnet/richpad-mainnet-20261217T035350Z.dump`. The app was healthy after 15 s with 0 restarts and no log errors. Only `app` changed. Record: `/opt/richpad/mainnet/97e34440…-post-buy-call/final.json`. Verified after the switch: `/api/status` and `/api/capabilities` report build `97e34440…`, `mainnet-beta` and `mainnetActivationAuthorized:false`; `/api/health` reports `ok:true` with mint `Bv1a7…`. Fee owner `M1Hf…` and 100 bps are unchanged, and the new chunks are served. `npm run test:smoke` against richpad.fun after the switch: 78 passed, 6 skipped, 0 failed (desktop and mobile). It ran from about 03:55 to 03:59:52 UTC, which is before the 34c12e08 switch, so it covered 97e34440.

Rollback (app only):

```bash
docker compose -p richpad-mainnet -f /opt/richpad/readiness-inventory-20261213T094511Z/financial-lifecycle-rollout-plans-v1/mainnet/f1dc7a2aae711a660c7b72b145b3852e5fa6b878/20261213T162337250011Z/app.a9299a525ef2311d621e9d54a898d91a956aa497-main-release.private.json \
  up -d --no-deps --no-build --pull never app
```

## Frontend hotfix 34c12e08 — 17 December 2026

Call **Est. P&L** shows `+$0.00 (+0.00%)` instead of float noise such as `+$3.0e-15` when entry and current market caps match. Hotfix branch `hotfix/pnl-zero-on-97e34440`: live `97e34440` plus a cherry-pick of `4d5382eb`, which touches only `src/features/callouts/call-metric-values.js`. Later `main` commits (referral claim minimum, X claim rebroadcast) were not shipped.

Build (`tmp/mainnet-deploy/build-pnl-zero.sh`): reuses the LF source kept at `/opt/richpad/mainnet/97e34440…-post-buy-call/cand` and uploads only the changed file. A rebuild of `97e34440` with the live build arguments gave a `/app/dist` byte-identical to live. Candidate image `sha256:eb8cacae5f974ba1cea1ad1fcbe14cb56fb800b5759688184cca24c6b29246ff` differs from live only in frontend assets, `index.html`, `build-settings.json` and the one source file; `server/` and `node_modules` are unchanged. Image config differs only in build ID and revision label. Public `build-settings.json` differs only in `sourceDigest`, now `f4499cd3…`.

Switch (`tmp/mainnet-deploy/switch-34c12e08-app.sh`, wrappers `pnl-switch-dry/go.sh`): same locks and gates, against compose sha256 `9b2d3962…`. The resolved-config diff was 4 lines (image and `FUNDED_BUILD_ID`). Backup: `/opt/richpad/backups/mainnet/richpad-mainnet-20261217T040018Z.dump`. The app was healthy after 20 s with 0 restarts and no log errors. Only `app` changed. Record: `/opt/richpad/mainnet/34c12e08…-pnl-zero/final.json`. Verified after the switch: `/api/status` and `/api/capabilities` report build `34c12e08…` and `mainnet-beta`, `/api/status` reports `mainnetActivationAuthorized:false`, and `/api/health` reports `ok:true` with mint `Bv1a7…`. Fee owner `M1Hf…` and 100 bps are unchanged, and the new chunks are served. `npm run test:smoke` against richpad.fun after the switch: 78 passed, 6 skipped, 0 failed (desktop and mobile).

Rollback (app only):

```bash
docker compose -p richpad-mainnet -f /opt/richpad/readiness-inventory-20261213T094511Z/financial-lifecycle-rollout-plans-v1/mainnet/f1dc7a2aae711a660c7b72b145b3852e5fa6b878/20261213T162337250011Z/app.97e3444055535ea1cbedf51ef91df9c09cf1edc9-post-buy-call.private.json \
  up -d --no-deps --no-build --pull never app
```

## App-first manual claims hotfix 700c6a91 — 17 December 2026

Owner-requested. Hotfix branch `hotfix/app-first-claims-on-34c12e08`: live `34c12e08` plus cherry-picks of `0580c5a3` and `77f420f4`, with conflicts resolved to keep the live base (the referral claim minimum and earnings split from `main` are **not** shipped). It also adds `server/x-wallet-rebroadcast.mjs` from `dfd6bf64` unchanged, because the trading-referral claim imports it; the X transport change itself is not shipped. Every manual claim route still refuses outside Devnet, so on Mainnet the visible change is limited to claim UI copy ("Claim in progress" state); the custody claim routes and private pair-token claim client were removed.

Build (`tmp/mainnet-deploy/build-app-first-claims.sh`): uploaded LF `git archive`s of `34c12e08` and `700c6a91`; the `34c12e08` archive is identical to the source kept at `/opt/richpad/mainnet/34c12e08…-pnl-zero/cand`. Candidate image `sha256:821d5de840abf47f644591aa2a823333c5d20b2d95283e38168ad7a214fe5c39`: every `/app` difference from live is one of the hotfix's 40 source files, `dist/index.html`, `dist/admin.html`, `build-settings.json` and 54 frontend asset lines; `node_modules` is unchanged. Image config differs only in build ID and revision label.

Switch (`tmp/mainnet-deploy/switch-700c6a91-app.sh`, wrappers `appfirst-switch-dry/go.sh`): same locks and gates against compose sha256 `dbd7cd9b…`; resolved-config diff 4 lines (image and `FUNDED_BUILD_ID`). Backup `/opt/richpad/backups/mainnet/richpad-mainnet-20261217T065240Z.dump`. Healthy after 15 s, 0 restarts, no log errors; only `app` changed (gateway stays `f1dc7a2a`). Record: `/opt/richpad/mainnet/700c6a91…-app-first-claims/final.json`. Verified: `/api/status` and `/api/capabilities` report build `700c6a91…` and `mainnet-beta`, `mainnetActivationAuthorized:false`; `/api/health` `ok:true`, mint `Bv1a7…`, 100 bps. `npm run test:smoke` against richpad.fun: 78 passed, 6 skipped.

Rollback (app only):

```bash
docker compose -p richpad-mainnet -f /opt/richpad/readiness-inventory-20261213T094511Z/financial-lifecycle-rollout-plans-v1/mainnet/f1dc7a2aae711a660c7b72b145b3852e5fa6b878/20261213T162337250011Z/app.34c12e084be728af9e5266a10194f146b768f67a-pnl-zero.private.json \
  up -d --no-deps --no-build --pull never app
```

## Full main release 76bf9ea4 — 19 December 2026

Owner-requested ("Release current main", then "Local main 76bf9ea4, push it"). Live hotfix `700c6a91` (image `sha256:821d5de8…5c39`) was replaced by `main` `76bf9ea4d37311c513599342fa15dfbdc9f6e212` (image `sha256:8b6364912ec94cb1be2977d55febcd1138605da2a25ce9171f0f3218903dd8af`). `main` was pushed to GitHub first (`2659217a..76bf9ea4`). The hotfix commits `0580c5a3`, `77f420f4` and `dfd6bf64` are all in `main`. Main adds the Contact support page with admin replies (support replies need no admin email code), site-wide metric colours, menu navigation that keeps page data, and the Airdrops ledger layout. **Only `app` was switched.** `rpc-gateway` stays on `f1dc7a2a`: since `a9299a52` its image sources changed only in `network-write-policy.mjs`, whose additions are HTTP paths the gateway does not serve.

Pre-release review: `server/network-write-policy.mjs` adds exactly four Mainnet non-program POST entries, all for Contact support: `/api/support/requests` and `/api/support/requests/lookup` (rate-limited per client and globally, size-capped, app origin only), `/api/support/requests/<32-hex>/messages` (needs the request's private token), and `/api/admin/support-requests/<32-hex>` (admin session). None touches chain state. New boot components stay inert on Mainnet: the recipient-claim reconciler starts only inside the Devnet worker branch, the Devnet QA minimum needs `FUNDED_DEVNET_QA_MINIMUMS_ENABLED` (unset, and refuses outside Devnet), and the social-origin rewrite is a no-op because `PUBLIC_APP_URL=https://richpad.fun`. Storage changes are additive only (new `supportRequests` ledger bucket; no SQL change), so rolling back to `700c6a91` is schema-safe.

Build: the candidate's source tree on the server (`/opt/richpad/mainnet/76bf9ea4…-main-release/cand`) was proven file-for-file identical to a local LF `git -c core.autocrlf=false archive 76bf9ea4` (tree digest `bc87c092…`), built with the live Mainnet build arguments (`tmp/mainnet-deploy/build-main-76bf9ea4.sh`). `node_modules` unchanged; image config differs only in `FUNDED_BUILD_ID` and the revision label; public `build-settings.json` differs only in `sourceDigest` (now `363c3819…`): Mainnet, mint `Bv1a7…`, fee recipient `M1Hf…`, 100 bps, empty router and pool.

Switch (`tmp/mainnet-deploy/switch-76bf9ea4-app.sh`, wrappers `main76-switch-dry/go.sh`): both release locks, drift gate on image, compose label and compose sha256 `a797e88a…`; resolved-config diff 4 lines (image and `FUNDED_BUILD_ID`). Backup `/opt/richpad/backups/mainnet/richpad-mainnet-20261219T034006Z.dump`. Healthy after 20 s, 0 restarts, no log errors. New compose: `…/20261213T162337250011Z/app.76bf9ea4…-main-release.private.json`. Record: `/opt/richpad/mainnet/76bf9ea4…-main-release/final.json`. Only `app` changed among `richpad-*` containers; no `funded-vip-devnet-*` container was touched by this switch (that stack had been redeployed to `76bf9ea4` by another session at 03:37 UTC, before the switch).

Verified after the switch: `/api/status` and `/api/capabilities` report build `76bf9ea4…` and `mainnet-beta`, `mainnetActivationAuthorized:false`; `/api/health` `ok:true` with mint `Bv1a7…`; fee owner `M1Hf…` and 100 bps unchanged; new chunks served; `/api/support/config` reports `enabled:true` on `mainnet-beta`. `npm run test:smoke` against richpad.fun: 74 passed, 6 skipped, 4 failed. On an isolated rerun `page /#referrals` and `help guide links` passed (flaky); **Airdrops keeps the wallet gate and searchable directory attached** fails on desktop and mobile: with no indexed airdrops the search box now stays visible, because the Airdrops ledger layout (`3460c508`, `styles/pages/airdrop-directory.css:70`) forces `.airdrop-directory-tools` to `display:block` over the empty-state rule. Cosmetic; left live pending the owner's decision.

Rollback (app only):

```bash
docker compose -p richpad-mainnet -f /opt/richpad/readiness-inventory-20261213T094511Z/financial-lifecycle-rollout-plans-v1/mainnet/f1dc7a2aae711a660c7b72b145b3852e5fa6b878/20261213T162337250011Z/app.700c6a91dc34a2f026fc5832b935d4c669d6149d-app-first-claims.private.json \
  up -d --no-deps --no-build --pull never app
```

## Full main release 1b79ceb8 — 19 December 2026

Owner-requested ("Deploy latest codes to main net"). Live `76bf9ea4` (image `sha256:8b636491…d8af`) was replaced by `main` `1b79ceb89d8ac4bb8aef6a268859c3cd6b786c8f` (image `sha256:05d37e6f6468249ceecc01f3136b63130d222efe4814f1b68581c23ad100fcbb`), the same code as the funded.vip Devnet release `7e87e143` plus its release record. Local `main` equalled `origin/main` before the build. Adds PRs 58–66: doubled boost package durations, 7-day wallet sign-in, automatic sign-in on wallet connect, claim-stage labels on claim buttons, compact paid X reward rows, creator-fee claim times, developer lock time on the token About tab, $RICH balance in the Airdrops wallet bar, Airdrops empty-state search hidden, and holder carry-forward code. **Only `app` was switched**; `rpc-gateway` stays on `f1dc7a2a` (no gateway source changed). `server/network-write-policy.mjs`, migrations, `package*.json`, Dockerfiles and Compose are unchanged.

Holder carry-forward stays **off** on Mainnet (`FUNDED_HOLDER_CARRY_FORWARD` unset): Mainnet runs without the program, so there are no holder payouts for it to affect.

Build (`tmp/mainnet-deploy/build-main-1b79ceb8.sh`): kept LF tree of `76bf9ea4` plus an uploaded LF delta of the 81 added/modified files (no deletions); the result is file-for-file equal to `git -c core.autocrlf=false archive 1b79ceb8` (tree digest `641bc26b…`; compute it with GNU `sha256sum` output, Windows' `*` marker changes the digest). `node_modules` unchanged; image config differs only in `FUNDED_BUILD_ID` and the revision label; `build-settings.json` differs only in `sourceDigest` (now `f8d00851…`). The old image is also tagged `funded-financial-lifecycle-mainnet:rollback-76bf9ea4`.

Switch (`tmp/mainnet-deploy/switch-1b79ceb8-app.sh`, wrappers `main1b79-switch-dry/go.sh`): both release locks, drift gate on image, compose label and compose sha256 `e07cd02a…`; resolved-config diff 4 lines (image and `FUNDED_BUILD_ID`). Backup `/opt/richpad/backups/mainnet/richpad-mainnet-20261219T122405Z.dump`. Healthy after 15 s at 12:24 UTC, 0 restarts, no log errors. New compose: `…/20261213T162337250011Z/app.1b79ceb8…-main-release.private.json`. Record: `/opt/richpad/mainnet/1b79ceb8…-main-release/final.json`.

Verified after the switch: `/api/status` and `/api/capabilities` report build `1b79ceb8…` on `mainnet-beta`, status operational; `/api/health` `ok:true`, mint `Bv1a7…`, fee router null, 100 bps; public `build-settings.json` Mainnet, fee recipient `M1Hf…`, empty router and pool. `npm run test:smoke` against richpad.fun: 78 passed, 6 skipped, 0 failed (the Airdrops empty-state failure from `76bf9ea4` is fixed).

Rollback (app only):

```bash
docker compose -p richpad-mainnet -f /opt/richpad/readiness-inventory-20261213T094511Z/financial-lifecycle-rollout-plans-v1/mainnet/f1dc7a2aae711a660c7b72b145b3852e5fa6b878/20261213T162337250011Z/app.76bf9ea4d37311c513599342fa15dfbdc9f6e212-main-release.private.json \
  up -d --no-deps --no-build --pull never app
```
