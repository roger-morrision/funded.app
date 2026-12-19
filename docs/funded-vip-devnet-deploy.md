# Deploying to funded.vip (Devnet)

funded.vip is the **Devnet** test deployment of the app. It runs as the Docker Compose project
`funded-vip-devnet` on the same server as the Mainnet site (66.29.149.166). Mainnet (richpad.fun) runs
beside it as the `richpad-*` containers and **must never be touched** by a funded.vip deploy.

Deploy only when the user asks. Other chat sessions work in this checkout and may deploy too, so always
start from what is running now, never from a remembered compose file.

## Later recovery checkpoint — 13 December 2026

The later `f1dc7a2a` recovery release placed the Devnet app in a financial-admission
hold and preserved six original financial producer containers frozen, with their
original memory and stores. Their clean retirement was not certified. Preserve
that recovery boundary until the original payouts are reconciled; the historical
activation and rollback commands below do not authorize restarting, recreating,
unpausing or reconnecting those producers. Verify the latest per-service state
before any future release.

## Earlier safety addendum — 13 December 2026

This addendum supersedes the historical activation, rollback and password-login procedure below for the current deployment. The live app configuration is outside `activate-remote.py`'s supported `/opt/funded-vip-devnet/.../compose.json` layout. **Do not use that historical activation helper or run the old rollback commands against the current services.** Its reservation-preservation helper is not wired in, and copying the old app configuration alone would omit later service-specific recovery changes.

The owner rebooted the shared VPS at 07:10 UTC. Devnet PostgreSQL/Redis then failed to start because dynamically allocated endpoints occupied their fixed addresses; the gateway had acquired Redis's `172.26.0.2`. Same-container recovery retained volumes, images and nonnetwork bindings. All future release candidates and rollback configurations must carry these validated explicit reservations:

| Physical network | Service | Explicit IPv4 address |
|---|---|---|
| `funded_vip_devnet_database` | `db` | `172.24.0.2` |
| `funded_vip_devnet_database` | `app` | `172.24.0.3` |
| `funded_vip_devnet_database` | `rpc-gateway` | `172.24.0.4` |
| `funded_vip_devnet_database` | `agency-buyback-worker` | `172.24.0.5` |
| `funded-vip-devnet_rpc-cache` | `rpc-cache` | `172.26.0.2` |
| `funded-vip-devnet_rpc-cache` | `rpc-gateway` | `172.26.0.3` |

The pure [`private_networks.py`](../scripts/funded-vip-devnet/private_networks.py) helper validates supplied inspection objects and returns a detached candidate configuration; it performs no Docker or filesystem action. Its 18 reviewed fixture tests retain the original 11 strict whole-project cases and add seven service-specific cases. For a service-specific Compose file, `preserve_selected_private_network_reservations()` first validates all six live reservations, then preserves only the selected services' existing attachments; it does not invent missing service or network definitions. An unnamed exact physical network key qualifies only with `external: true`; managed/internal declarations need an explicit matching `name`. Supply the complete current private-network endpoint inventory. Never derive a reservation from dynamic `IPAddress`, pin observed dynamic egress addresses, or recreate networks/volumes to resolve an address conflict. [Recovery and retained network overlay](evidence/devnet-reboot-network-recovery-2026-12-13.json), [reviewed helper qualifications](remaining-acceptance-remediation-2026-12-13.md#findings-that-remain-qualified).

Baselines must be inspected per service before building either candidate or rollback. At 09:07:01 UTC, the agency worker was aligned to the then-existing app build `66e265749befb47a323cc4bed38203cacf0eef8a`, image `2260dcff…98dc5`. The app then used `/opt/richpad/onchain-feed-speed-20261212/devnet/compose.candidate.json`; the agency's accepted configuration and adjacent rollback were `/opt/richpad/devnet-agency-readiness-recovery-20261213T090556Z/compose.candidate.json` and `compose.rollback.json`, with agency container `7e7fd906…4f664`. Other eight Devnet and seven Mainnet identities/bindings were preserved. Those are historical recovery identities, superseded by the owner's later `11f194c1…` claim release. Check complete runtime fields and destination-keyed mounts; normalize representational empty-DNS/mount-order differences without dropping field checks. [Agency recovery](evidence/devnet-agency-build-recovery-2026-12-13.json).

The independent price RPC was recovered using the official Devnet HTTPS endpoint, validated in the exact signer image for full genesis/program identity before key access; its signer policy and file identity were preserved. Both sites were operational at 09:10 UTC and Devnet V3 readiness was true. That recovery did not deploy the reporting corrections or local budget tool. Mainnet's reporting correction was subsequently deployed as `6eb28e99665ef0bba076c36fcc3d3bc3d25b5ab4`, image `53d33b24…03284f`; Mainnet program admission remains false. [Price recovery](evidence/devnet-price-rpc-recovery-2026-12-13.json), [current handoff](remaining-acceptance-remediation-2026-12-13.md).

**Recorded disposition at 11:17 UTC:** Devnet app and agency retain the owner's build `11f194c1bf2e4534b4a89ab0f3a001962f56a04d`, image `5fb5b506…edc129`. The attempted `28fcd78e…` reporting image was refused before replacement: the app logged `DRAIN_UNCONFIRMED` at `http-handlers`, before FILE drain ran. Original primary PID **8**, start ticks **864231**, remains alive with its financial workers and accepted jobs. At 11:06:27 UTC, an additional API-only Node process, PID **4650**, restored HTTP inside that same existing container. It starts no financial schedulers, has its additional outflow monitor disabled, and preserved all 16 container identities/bindings and all six explicit reservations. These PID values identify the recorded observation and must be freshly checked before any future operation. [Recovery evidence](evidence/readiness-current-recovery-2026-12-13.json).

**Post-build observation at 11:49 UTC:** all 16 container identities remained unchanged from the 11:17 proof; all 16 roles were running, all 15 configured health checks passed, and eight selected public GETs returned HTTP 200. The read-only collector compared whitelisted runtime bindings; complete binding preservation is inherited from the retained build/recovery proofs. Devnet still used `11f194c1…` and the same primary/bridge process identities, with V3 readiness true and its old generic configuration inventory still missing `productionRpc`/`marketProvider`. Mainnet still used `6eb28e99…`, with program admission and V3 readiness false. No old-primary drain or financial quiescence was certified. [Post-build live evidence](evidence/readiness-post-build-live-refresh-2026-12-13.json).

The new build-only candidates are Mainnet `17fb9d2cd11022baf86fbbc350621a8af74b68b9`, image `264307e2…f6f248`, and Devnet `78e4734d53e29eb901418868a8ddfdbdc089bf31`, image `023686cb…9eb71`. Both passed 23 offline image cases and exact browser-asset preservation, with all 16 runtime bindings retained during their builds. **Neither image is deployed.** These build proofs do not authorize a restart, replace the live source identities above, or certify the original primary's financial drain. [Source CI](evidence/readiness-http-scope-ci-2026-12-13.json), [build and recovery handoff](remaining-acceptance-remediation-2026-12-13.md).

The bridge is temporary and does not survive a container restart. Healthy HTTP and container health now reflect that API process; they do not certify shutdown or financial quiescence of the original primary. Old in-memory claim actors remain with their original process. **This runbook admits no app restart/recreate, process retirement, forced stop, shutdown-latch reset or original-record deletion.** Any future permanent release or old-process retirement requires a separately reviewed recovery boundary for its workers, detached jobs and PG/FILE originals; new source tests or a successful drain of the bridge alone cannot establish that boundary. The Devnet reporting correction and the HTTP URL-scope source fix remain undeployed in the observed images.

SSH now uses the existing dedicated deployment key with a pinned host key. Fresh key-only login succeeded before and after reload; effective password and keyboard-interactive authentication are disabled and root policy is `without-password`. The password-login description in the historical tools section is obsolete. Keep a verified rollback session until a fresh key-only connection succeeds after any future SSH-policy change. [SSH evidence](evidence/ssh-key-only-hardening-2026-12-13.json).

Historical service summaries, verification/restart examples and release procedures follow. This safety addendum and fresh per-service inspection govern future actions; those examples confer no restart or retirement authority.

## What runs

| Service (container `funded-vip-devnet-<name>-1`) | Image | Notes |
| --- | --- | --- |
| `app` | `funded-vip-devnet:<full-rev>` | API + browser bundle + background workers (community, holders, daily bonus). |
| `fee-collector` | same app image | Collects creator fees; QA minimums via env. |
| `buyback-worker`, `agency-buyback-worker` | same app image | Agency worker heartbeat must carry the app's `FUNDED_BUILD_ID`. |
| `rpc-gateway` | `funded-vip-devnet-gateway:<rev8>` | Own image (`Dockerfile.rpc-gateway`); rotates free and paid RPC providers, Redis cache. |
| `tunnel` | cloudflared | Recreate it after every app recreate. |
| `db`, `rpc-cache`, `price-signer` | unchanged | Do not touch during an app release. |

Compose files are JSON chains under `/opt/funded-vip-devnet/<rev8>[-tag]/compose.json`. The **tip** is the file
the running app container was started from:

```bash
docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' funded-vip-devnet-app-1
```

Each release writes a new directory, so the previous file stays as the rollback target. Secrets live in
`/opt/funded-vip-devnet/20261201/secrets/` (RPC pool file, bonus price key, email password, signers). Never print
them, never copy them into the repo or a compose file, and never put a secret in an environment variable.

## Tools

- `tmp/mainnet-deploy/remote-io.py` (git-ignored `tmp/`): `run <script.sh> [timeout]`, `put <local> <remote> [mode]`,
  `get <remote> <local>`. `run` uploads a local script file and executes it on the server, so write every remote
  command of this guide into a small local `.sh` file and pass that file to `run`. It logs in with the server password kept in `.secrets/.server`. Set `MSYS_NO_PATHCONV=1` in
  Git Bash so `/tmp/...` arguments are not turned into Windows paths.
- The two server scripts must reach the server with LF line endings. If the checkout converted them to CRLF
  (Windows `core.autocrlf`), upload them from `git show HEAD:scripts/funded-vip-devnet/<file>` instead.
- `scripts/funded-vip-devnet/build-remote.sh <full-rev> [gateway]` runs on the server and builds the images.
- `scripts/funded-vip-devnet/activate-remote.py <full-rev> [--gateway] [--tag NAME] [--env KEY=VALUE ...]` runs on the
  server and switches the stack. Put `--env` last. It never prints environment values.

## Release procedure

1. **Commit first.** Build exactly what is committed: `git status` clean for your files,
   `npm run check` and `npm run build` pass. The former Node unit suite has been removed.
2. **Archive and upload** (rev = `git rev-parse HEAD`, short = first 8 characters):
   ```bash
   git archive --format=tar.gz -o funded-vip-src-<short>.tar.gz HEAD
   python tmp/mainnet-deploy/remote-io.py put funded-vip-src-<short>.tar.gz /tmp/funded-vip-src-<short>.tar.gz
   python tmp/mainnet-deploy/remote-io.py put scripts/funded-vip-devnet/build-remote.sh /tmp/build-remote.sh 700
   python tmp/mainnet-deploy/remote-io.py put scripts/funded-vip-devnet/activate-remote.py /tmp/activate-remote.py 700
   ```
3. **Build on the server** (about 3 minutes; start it detached from a `run` script, then poll the log with another `run`). Needs at least 6 GB free disk.
   ```bash
   nohup bash /tmp/build-remote.sh <full-rev> > /tmp/build-<short>.out 2>&1 &
   # only when server/rpc-gateway*.mjs, server/rpc-rotation.mjs or Dockerfile.rpc-gateway changed:
   nohup bash /tmp/build-remote.sh <full-rev> gateway > /tmp/gw-<short>.out 2>&1 &
   ```
   Success prints `app id=sha256:... revision=<full-rev>` (and `gateway id=...`).
4. **Activate**:
   ```bash
   python3 /tmp/activate-remote.py <full-rev>                 # app + workers + tunnel
   python3 /tmp/activate-remote.py <full-rev> --gateway       # also swaps the gateway image and restarts workers
   python3 /tmp/activate-remote.py <full-rev> --tag qa --env FUNDED_DEVNET_QA_HOLDER_MINTS=<mint1>,<mint2>
   ```
   The last line must say `richpad-* containers unchanged: True`. If it says `False`, stop and report it.
   A configuration-only change (no code) skips steps 2 and 3: run `activate-remote.py` for the revision that is
   already running, with a new `--tag` and the `--env` overrides.
5. **Verify** (details below), then record the release (revision, what changed, evidence) in the relevant log.

If an `activate` is run twice for the same revision, give the second run a different `--tag` so the earlier
compose file stays available for rollback.

## Verify

```bash
curl -s https://funded.vip/api/health                  # ok:true, build id equals the new full revision
curl -s https://funded.vip/api/v3-launch-config        # ready:true (needs the holder worker and agency worker heartbeat)
docker ps --format '{{.Names}} {{.Status}}' | grep funded-vip   # app, workers, gateway healthy
docker ps --format '{{.Names}}' | grep -c '^richpad-'            # Mainnet container count unchanged
```

`/api/v3-launch-config` can flap to `ready:false` for a minute after a recreate while the agency heartbeat catches
up, or when the RPC providers are cooling down after a 429. Wait two minutes before treating it as a failure; if it
stays false, read the worker logs (`docker logs --since 10m funded-vip-devnet-agency-buyback-worker-1`).
Restarting the three workers fixes stale connections after a gateway recreate (`--gateway` does this itself).

## Rollback

```bash
docker compose -p funded-vip-devnet -f /opt/funded-vip-devnet/<previous-dir>/compose.json up -d --no-deps --no-build --pull never \
  app fee-collector buyback-worker agency-buyback-worker
docker compose -p funded-vip-devnet -f /opt/funded-vip-devnet/<previous-dir>/compose.json up -d --no-deps --no-build --pull never --force-recreate tunnel
```

Old images and source directories (`/opt/funded-vip-devnet/src-<rev>`) stay on disk. Do not prune them during a release.
Database migrations are not run by the release; the database is shared and is not rolled back.

## Configuration that is changed by compose overrides

- **QA minimums** (Devnet test thresholds): `FUNDED_DEVNET_QA_MINIMUMS_ENABLED=true`,
  `FUNDED_DEVNET_QA_HOLDER_MINTS` (at most 8 mints; the QA collection threshold 100000 lamports applies to these
  mints only, every other coin needs 0.01 SOL accrued), `FUNDED_DEVNET_QA_FEE_COLLECTION_MIN_LAMPORTS`.
  Set the mint list on both `app` and `fee-collector`.
- **Paused fee collection**: `FUNDED_FEE_COLLECTION_PAUSED_MINTS` on `fee-collector`.
- **Admin post emails**: `FUNDED_LAUNCH_POST_EMAIL_ENABLED=true` and `FUNDED_ADMIN_EMAIL` on `app`; the sender and
  app-password come from `FUNDED_ADMIN_EMAIL_FROM` and the mounted `admin-email-password` secret
  (see [admin-launch-post-email.md](admin-launch-post-email.md)).
- **RPC providers**: the gateway reads the paid pool from `FUNDED_RPC_PAID_URLS_FILE` (one URL per line, first is used
  first). Edit the file on the server (keep a `.bak`), then recreate `rpc-gateway` and restart the workers.
  The free endpoint is paced in `scripts/run-rpc-gateway.mjs`.
- `X_POST_ENABLED` stays `false`: nothing is posted to X automatically.

## Rules

- Devnet only. Never run these scripts against the `richpad-*` stack, never restore old Devnet services, and never
  run the local `devnet-api` preview while this stack runs (both would act as the same Devnet authority).
- Do not widen `server/network-write-policy.mjs` (the Mainnet write allowlist).
- Do not use `tmp/mainnet-deploy/ship.sh`; it is the historical Mainnet script and changes dependencies and secrets.
- Mainnet releases follow `docs/mainnet-nonprogram-site-release.md`, not this document.
- Another session may have deployed after you. Re-read the tip (above) before every activation, and mention in your
  report which compose file you started from.

## Trading-fee referral release — December 8, 2026

Owner-authorized release `affece868343521b0aad46df7dba50bed70d4ec9` runs from `/opt/funded-vip-devnet/affece86-trading-referrals/compose.json`, with `FUNDED_APP_TRADE_REFERRALS_ENABLED=true`. The release began at `/opt/funded-vip-devnet/ec22c305-analytics/compose.json` and merged its deployed analytics changes before building. All 2,509 committed source blobs were verified before the server build; unchanged assets were reused from the previous source tree to avoid the slow full-archive upload.

Acceptance found and fixed PostgreSQL object-key ordering in allocation proofs, legacy scan hash refresh, and reuse of one approval for two equal-sized entitlements. New claims bind the quote and level in a signed memo, with an atomic signature uniqueness check. Existing pending wires retain their original recovery identity.

Final checks: 666 root tests and 645 security checks passed. Public API acceptance verified two fresh trades and six finalized SOL claims on the final build. Across both deployed acceptance runs, twelve claims were paid, with zero pending or duplicate signatures and no outstanding commissions. Every Devnet service was healthy; all seven Mainnet containers retained their IDs and start times. Public health, build identity, referral readiness and V3 launch readiness passed. Unused native QA balances were refunded. Live paired-token execution and the earlier owner-authentication/worker fault-injection gaps remain outside this evidence.

See [the deployed release manifest and transaction signatures](evidence/app-trading-fee-referrals-deployed-2026-12-08.json). To stop new referral quotes while preserving funded obligations, keep this code and disable the feature flag; claims and receipt recovery remain available.

## Devnet UI and paired referral acceptance — December 8, 2026

Release `5d8178a621220ff040531c2bbc45f95e69303d0d` runs from `/opt/funded-vip-devnet/5d8178a6-ui-flows/compose.json`, starting from the `affece86-trading-referrals` tip. All 2,531 committed blobs were verified before the server build. An isolated source export passed 728 root tests, 682 security checks, the production build and unchanged CSS budgets. All seven Mainnet containers remained unchanged.

This release adds complete mobile claim details, token artwork and navigation links, strict zero-fee inventory classification, packet-safe paired-token account setup and configured-pool RICH Quick Buy. Live USDC buy/sell acceptance verified six L1–L3 payouts and same-signature replay, then refunded unused QA balances. Isolated production-scheduler SOL/USDC crash recovery also verified original signatures without replacement sends. Owner claim/admin journeys and the remaining fresh lifecycle checks are not covered by these results.

See [the release evidence and remaining acceptance scope](evidence/devnet-fixes-deployed-2026-12-08.json). A subsequent fresh native collection exposed an additional service-level zero-fee guard; the finalized buy must be retained while that guard is repaired.

Follow-up `3aac70c4e94bd238f58913a68648092ce14cbf82` is deployed at `/opt/funded-vip-devnet/3aac70c4-ui-flows/compose.json`. Its 2,534 committed blobs were verified; 738 root tests, 690 security checks, the build and unchanged source/CSS budgets passed. It fixes the inner collection guard, retains complete collection proofs across interrupted settlement scans under the same freshness/deadline limits, and restores Quick Buy preparation feedback. The original QA buy's collection and settlement then finalized. All seven Mainnet containers remain unchanged. Current financial acceptance and worker-health limits are recorded in the linked evidence; this is not an all-flows completion claim.

## Creator-fee mobile claim fix — December 8, 2026

Owner-authorized release `43722a1333516b47258e3c0fcd45b1b7c18c86a7` runs from `/opt/funded-vip-devnet/43722a13-creator-claim/compose.json`, starting from `/opt/funded-vip-devnet/3aac70c4-ui-flows/compose.json`. The app and three workers use image `sha256:e375b4ae175c749f794c5b3aad984ed2b2f9adb32eeb0cb08a10725608e8e523`. All 2,535 committed source blobs were verified before building; unrelated unfinished checkout changes were excluded. The isolated source passed 741 root tests and 693 security tests, with one optional test skipped in each suite and zero failures. Syntax, source-size, CSS budgets and the production build passed.

Mobile claims now carry explicit claim details through the relay and support the wallet signature before the payout authority completes the transaction. Validation requires the exact reviewed transaction and valid wallet signature. Batch claim responses supply their actual recipient, including reward vaults; unknown destinations remain explicit.

Live verification exercised the served review page and signature relay with synthetic identities at 320, 390, 900 and 1280px, then verified the returned signature with the payout verifier. No blockchain transaction was submitted by this check, and a real Phantom approval and creator payout remain user actions. Public health, release identity, frontend digest and launch readiness passed. All monitored Devnet services became healthy after their initial cycles; all seven Mainnet containers retained their IDs, images and start times. No database migration or program upgrade ran. See [the deployment evidence](evidence/creator-fee-mobile-claim-deployed-2026-12-08.json).

## Creator-fee claim end-to-end acceptance — December 9, 2026

Release `9cf25ea5e8c26cfd9c51930caab37ac9567892e0` runs from `/opt/funded-vip-devnet/9cf25ea5-creator-claim-receipt/compose.json`, starting from `/opt/funded-vip-devnet/2d1a0c9e-creator-claim-window/compose.json`. The app and three workers use image `sha256:6dc21e4b86d1ee578443cccc2d7f50687baf577ca64fa79bd39f59d284ea8201`. All 2,610 committed source blobs and eight live runtime files were verified. All 927 root tests and 880 security tests passed with zero failures or skips; syntax, source-size/CSS budgets and production builds passed.

Claims retain bounded request bodies, poll one detached verification job, and resume the verified preparation when the wallet approves. Expired originals require fresh absence proofs before replacement. Changed payment/source records reject approval, actor deadlines remain fixed, and verified batch withdrawal identity survives repeated per-collection recovery. The single claim has a bounded four-minute overall window while its individual proof, recovery, signing and submission limits remain intact.

On `2d1a0c9e`, live desktop buttons and the 390px mobile review/relay paid one 59,259-lamport claim and four remaining collections in one 164,514-lamport transaction. Independent Devnet RPC verified exact recipient credits, vault debits and both 10,000-lamport network fees: 203,773 lamports net credited. On the final release, each of the five collections was replayed twice, always returning its original finalized signature; the empty combined claim correctly returned409. Wallet balance stayed 564,769,415 lamports through replay, all claims rendered finalized, and the QA token's remaining creator fees were zero.

All monitored Devnet services are healthy, and all seven Mainnet containers retain their IDs, images and start times. The approval adapter used the dedicated Devnet QA wallet; physical Phantom app/device behavior was not exercised. See [the release, receipt and replay evidence](evidence/creator-fee-claim-fixed-e2e-2026-12-09.json).

## Creator-fee end-to-end test — December 9, 2026

The owner-requested live test on build `479d3d82ec2ac5a11a1aed3a0c3bbedf056409ef` **failed**. It used the existing dedicated QA creator wallet and finalized fee allocations, without creating trades or modifying entitlements. Wallet ownership sign-in, anonymous/wrong-wallet refusals, the desktop claim buttons, the mobile link, and the hosted claim review worked. One real QA wallet approval passed unsigned simulation and signed the exact prepared combined claim for 223,773 lamports. No physical Phantom device was exercised.

Two backend blockers prevented a finalized payout. The single claim returned `503 V3_PROOF_TIMEOUT` on four attempts: independently verified proof work took 25,687ms across twelve settlements, exceeding its 15,000ms endpoint deadline. The combined claim returned `202 verifying` while working in the background, then returned to `awaiting-wallet-signature` after approval. Its signed request body is read after the early HTTP response; a local HTTP characterization using the production claim-job and JSON-body helpers reproduced loss of that body, while reading it before detaching retained it.

The same approval was followed without signing a replacement. Independent Devnet RPC found no receipt for its signature after the approval blockhash expired. The QA balance stayed at 564,565,642 lamports, and the same 223,773 lamports remained unclaimed. Payout finality, payout balance deltas and paid-receipt replay therefore remain unverified. No runtime source, configuration or deployment changed during this test. See [the failed acceptance record](evidence/creator-fee-claim-e2e-2026-12-09.json).

## Entry MC label release — December 16, 2026

Release `11e3570ab453b4d5e24462f95dbb8c3f42dfd69e` (image `sha256:bb04ef64a23cdbcea8fbb803c965ed6eea5668ff32db1f00b00e43ae26a0a3b3`) replaced `a60eb57a6c3ce189cd5684dac40103a3546a946c`, which had been deployed about 30 minutes earlier. The only code change is the "Entry MC" label for a plain call's recorded market cap in `src/features/callouts/call-share.js`. The gateway did not change.

It started from the running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`. As the safety addendum requires, `activate-remote.py` was not used. The build used the committed `build-remote.sh` (hash checked) and a hash-checked `git archive` of the commit. The revision was then replaced in place in the tip compose file: 13 occurrences across 5 images, 4 revision labels and 4 `FUNDED_BUILD_ID` values. Only `app`, `agency-buyback-worker`, `fee-collector-e2e`, `buyback-worker-e2e` and `price-signer-e2e` were recreated, with `--no-deps --no-build --pull never`. The gateway, db, rpc-cache and tunnel were untouched.

Verified: `/api/status` and `/api/capabilities` report build `11e3570a…`. `/api/health` returns `ok:true`, and `/api/v3-launch-config` returns `ready:true` on Devnet. `/api/readiness` keeps its standing `ready:false` activation notice. All five recreated containers are healthy on the new image. The app and agency worker kept their fixed addresses `172.24.0.3` and `172.24.0.5`. All seven `richpad-*` containers kept their IDs, images and start times. The public chunk carries the new label, and Coin calls renders "Entry MC". Top 100 loads with no console errors.

To roll back, use the copy of the previous compose file in the same directory:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v11-a60eb57a6c3ce189cd5684dac40103a3546a946c.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## Quick Buy progress label release — December 16, 2026

Release `31f328ed4d74671845b6001c8665ee88168d76df` (image `sha256:493f5697b6b6d2b0681728367f7e0a0ba14b6e8ebcfffc196e7dca359b956be4`) replaced `ab6f312ed1025ae497ea6fd18bb04d47c4d42afd`, its direct parent. The only code change is in `src/features/trade/quick-buy.js` and `quick-buy-menu.js`. Quick Buy progress is now kept per mint and re-applied after live data re-renders cards and table rows, which had dropped the "Preparing buy…" and "Approve in wallet…" labels. A second Quick Buy picked while one is running now shows a message. The gateway did not change.

It used the same procedure as the Entry MC release. The running tip was `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, and `activate-remote.py` was not used. The `git archive` (sha256 `51a67996…a43c31b03`) and the committed `build-remote.sh` were hash-checked on the server. The revision was replaced in place: 13 occurrences, none of the old revision left. Only `app`, `agency-buyback-worker`, `fee-collector-e2e`, `buyback-worker-e2e` and `price-signer-e2e` were recreated, with `--no-deps --no-build --pull never`.

Verified: `/api/status` and `/api/capabilities` report build `31f328ed…`. `/api/health` returns `ok:true`, and `/api/v3-launch-config` returns `ready:true`. All five recreated containers are healthy, and the app and agency worker kept `172.24.0.3` and `172.24.0.5`. All seven `richpad-*` containers kept their IDs, images and creation times. On public Explore, choosing a Quick Buy amount showed "Preparing buy…". That label stayed on the toggle for 12 seconds while re-renders replaced the button node. Cancelling the wallet dialog restored "Quick Buy" and showed the connect-wallet message. No wallet signed and no transaction was sent. The quick-buy error report then received an existing `404` from `POST /api/client-errors`, which the client catches.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v11-ab6f312ed1025ae497ea6fd18bb04d47c4d42afd.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## Referral claim minimum and earnings split release — December 17, 2026

Release `6963ca5f7fa6be4372e833d27b146b308ac0b92d` (image `sha256:62ea3698633ee42bce37c56d6796c15798d4bfe2b948123211a42b19b56897f0`) replaced `98227dc9e0f149b4b5f548281f3e853cd15899f8`. It carries two changes:

- `1e669d67`: a new creator-fee referral claim, single or combined, must pay at least 0.001 SOL (`referral-claim-minimum.js`). Smaller amounts keep adding up; the server answers `409 REFERRAL_BELOW_MINIMUM`, and a saved or open claim is always finished. Trading-fee and standard custody claims are unchanged.
- `6963ca5f`: the Referrals page shows earnings "By source" (from coin creators and from trading fees), each coin's detail splits by source, and the Rewards page referral panel lists both sources. The claim center now stacks its sections instead of one row.

The gateway did not change. It used the same procedure as the Quick Buy release. The running tip was `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, and `activate-remote.py` was not used. The `git archive` (sha256 `ae2873f2…0b7a636cde`) and the committed `build-remote.sh` were hash-checked on the server. The revision was replaced in place: 13 occurrences, none of the old revision left. Only `app`, `agency-buyback-worker`, `fee-collector-e2e`, `buyback-worker-e2e` and `price-signer-e2e` were recreated, with `--no-deps --no-build --pull never`.

Verified: `/api/status` reports build `6963ca5f…`, `/api/health` returns `ok:true`, and `/api/v3-launch-config` returns `ready:true`. All five recreated containers are healthy, and the app and agency worker kept `172.24.0.3` and `172.24.0.5`. All seven `richpad-*` containers kept their IDs, images and creation times. The app container carries the minimum checks in both referral claim routes, and the public chunks contain the new "From coin creators" and minimum texts. The split panel was checked locally with sample data at desktop and mobile widths; no live wallet had referral rewards to show.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v11-98227dc9e0f149b4b5f548281f3e853cd15899f8.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## Client error report release — December 17, 2026

Release `7c135014033772a38932ef3857a0f8b63dd5fc68` (image `sha256:c0577a760577ec048b88be00edc212cfc93b1335ceeef496a8cacb2c1679b7e0`) replaced `6963ca5f7fa6be4372e833d27b146b308ac0b92d`, its direct parent's release. The only code change moves `POST /api/client-errors` in `server/routes/mainnet-market.mjs` above the Mainnet-only return, so Devnet logs Quick Buy and trade failures instead of answering 404. Same procedure as the release above: in-place revision swap in the running tip (13 occurrences, none left), the same five services recreated with `--no-deps --no-build --pull never`, gateway untouched.

Verified: `/api/status` reports build `7c135014…`, `/api/v3-launch-config` returns `ready:true`, all five containers are healthy, the app and agency worker kept `172.24.0.3` and `172.24.0.5`, and all seven `richpad-*` containers are unchanged. `POST /api/client-errors` now returns `200`.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v11-6963ca5f7fa6be4372e833d27b146b308ac0b92d.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## X claim app-first signing release — December 17, 2026

Release `53e40257bffc13fc1073a715a98bcdccf0155199` (image `sha256:9ced3f34379c01bf941eff234390c2995655b8851987097af6c35982908b5f83`) replaced `7c135014033772a38932ef3857a0f8b63dd5fc68`. Code changes since then: `dfd6bf64` (already in `7c135014`) re-sends a dropped X original until it finalizes; `53e40257` makes the app co-sign an X approval when preparing it, so the receiving wallet signs last (still paying the network fee) and the server only archives and sends after approval. This removes the 30-second post-approval window that slow `rpc-gateway` reads (1.4–3.7 s each) regularly exceeded, leaving signed claims unsent. The gateway did not change.

Same procedure as the Quick Buy release: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, `activate-remote.py` not used, LF `git archive` and committed `build-remote.sh` hash-checked on the server, 13 revision occurrences replaced in place, only `app`, `agency-buyback-worker`, `fee-collector-e2e`, `buyback-worker-e2e` and `price-signer-e2e` recreated with `--no-deps --no-build --pull never`.

Verified: `/api/status` reports `53e40257…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`. All five recreated containers are healthy; app and agency worker kept `172.24.0.3` and `172.24.0.5`. All `richpad-*` containers kept their IDs, images and creation times. No live wallet approval was exercised on this build.

Owner-requested data fixes (TEST17, mint `6f4J…wf5S`): two X payout originals that never reached the network and whose blockhashes had expired (`5hfw6ANK…`, sent once and dropped; `J6TqGg6J…`, signed but never sent) were removed from `automatic-rewards.json` through the ledger's own locked transaction, after re-checking on Devnet that each signature was unknown and its blockhash invalid. Copies are kept beside the ledger as `x-discarded-original-<sig12>.json`. The first claim was then paid (`5LMDnXE3…`, finalized).

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v11-7c135014033772a38932ef3857a0f8b63dd5fc68.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## App-first manual claims release — December 17, 2026

Release `0ce29443055e21da1611b576ee837cdba413a1eb` (image `sha256:6ee281e41b19e709b9f1d39b9c81ada32aae93643015b5085e43a31cbe4ad06e`) replaced `53e40257bffc13fc1073a715a98bcdccf0155199`. Changes: `0580c5a3` makes creator-fee, creator-referral and trading-fee referral claims app-signs-first (the app checks, simulates and signs when preparing; the receiving wallet signs last and pays the network fee; one approval per claim), shows "Claim in progress" on the reward panels and the X claim button with automatic refresh, and removes the inactive custody/generation claim paths; `77f420f4` returns expired, never-landed trading referral payments to claimable; `0ce29443` re-pins the writer census. `eaa782a8` (phone header and featured holder counts, from another session) is included. X funding (pre-funding) keeps its existing approval order. The gateway did not change.

Before release, a read-only inventory found no unfinished claim attempts on funded.vip (no pending trading referral, creator or referral payouts, no unverified X attempts or pre-funding), so no data was removed.

Same procedure as the Quick Buy release: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, `activate-remote.py` not used, LF `git archive` (sha256 `bc17dbd6…a652`) and committed `build-remote.sh` hash-checked on the server, 13 revision occurrences replaced in place, only `app`, `agency-buyback-worker`, `fee-collector-e2e`, `buyback-worker-e2e` and `price-signer-e2e` recreated with `--no-deps --no-build --pull never`.

Verified: `/api/status` reports `0ce29443…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`. All five recreated containers are healthy; app and agency worker kept `172.24.0.3` and `172.24.0.5`. All `richpad-*` containers kept their IDs, images and creation times. No live wallet approval was exercised on this build.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v11-53e40257bffc13fc1073a715a98bcdccf0155199.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## X funding app-first release 1bd71f7d — 17 December 2026

Release `1bd71f7da5f7657047e896c119c8cdc0fe550444` (image `sha256:a2e947533c1fa4e3dba8765c406110f76a52c7d9cdb1b8220f65b81ea4a5d94d`) replaced `0ce29443055e21da1611b576ee837cdba413a1eb`. Changes: `eddd93fe` makes X reward funding (automation, vault and funding phases) app-signs-first like the X payout. Each phase creates a never-closed program account at a fixed address, so a renewed approval cannot run twice. It also asks for the wallet input once per send and checks the shared setup target when the co-signed original is archived. `c12a49d2` (Buy & burn layout, from another session) and the Mainnet release record `1bd71f7d` are included. The gateway did not change. Approvals already prepared under the old order finish on the old path.

Same procedure as `0ce29443`: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, LF `git archive` (sha256 `cdd55e1e…9b3f`) and committed `build-remote.sh` (`7879298b…6660`) hash-checked on the server, 13 revision occurrences replaced in place, only `app`, `agency-buyback-worker`, `fee-collector-e2e`, `buyback-worker-e2e` and `price-signer-e2e` recreated with `--no-deps --no-build --pull never`.

Verified: `/api/status` reports `1bd71f7d…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`. All five containers are healthy; app and agency worker kept their reserved `172.24.0.3` and `172.24.0.5`. All `richpad-*` containers kept their IDs, images and creation times. No live wallet approval was exercised on this build.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v12-0ce29443055e21da1611b576ee837cdba413a1eb.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## Market load release 641224b9 — 17 December 2026

Release `641224b94bc998502b9cf35db9ace6f83e79f0f9` (image `sha256:ef403fae7225e50603d372f6a7eb69da5c7fd666cf0066e2f9daaa30aa0beddf`) replaced `1bd71f7da5f7657047e896c119c8cdc0fe550444`. The change: on Devnet the coin list reads the one-time Pump global beside the curve and pool reads instead of before them; curve progress fills in when it returns. The Home featured market cap now appears in 6.4–6.9 s (7.1–9.1 s before, three to four loads each). Buy & burn on a 390 px phone with a 4× slower CPU: layout shift 0–0.15 over seven loads (0.81 before `c12a49d2`); the rest is the panel's own text filling in.

Compose change in the same switch: the e2e test token `7a5V6iWMwEbhUHPJuYZ1zFHM7fnHuwek2QjRSihguTAg` was added to `FUNDED_DEVNET_QA_HOLDER_MINTS` (app and `fee-collector-e2e`) and `FUNDED_QA_HOLDER_MINTS` (app), now five mints, so its holder payouts use the QA policy (5-minute periods, 10,000-lamport minimum).

Same procedure as `1bd71f7d`: running tip, LF `git archive` (sha256 `934dbe22…e24d`), `build-remote.sh` (`7879298b…6660`), 13 occurrences replaced, the same five services recreated with `--no-deps --no-build --pull never`. Verified `/api/status` `641224b9…`, `/api/health` 200, `/api/v3-launch-config` `ready:true`, all five healthy, app and agency worker on `172.24.0.3` and `172.24.0.5`, all seven `richpad-*` containers unchanged. Rollback file: `compose.candidate.v12-1bd71f7da5f7657047e896c119c8cdc0fe550444.json`.

## Pinned X renewal app-first release fdba3230 — 17 December 2026

Release `fdba32300553de684d08949606dae3ed20ecf95d` (image `sha256:655dbcb15e7f362176fd89ba2302a93758552db17de89aeba1651336dfebdd35`) replaced `641224b94bc998502b9cf35db9ace6f83e79f0f9`, which another session had deployed on top of `1bd71f7d`. `fdba3230` contains it. The change: the one-case pinned X funding renewal now co-signs its new approval when it prepares it, so every X phase is app-first. After the renewal, the phase transport may replace that co-signed draft near expiry. The gateway did not change.

Same procedure as `1bd71f7d`: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json` (13 occurrences of `641224b9…`), LF `git archive` (sha256 `1a265e9b…3d77`) and the unchanged `build-remote.sh` (`7879298b…6660`) hash-checked, only `app`, `agency-buyback-worker`, `fee-collector-e2e`, `buyback-worker-e2e` and `price-signer-e2e` recreated with `--no-deps --no-build --pull never`.

Verified: `/api/status` reports `fdba3230…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`. All five containers are healthy; app and agency worker kept `172.24.0.3` and `172.24.0.5`. All `richpad-*` containers kept their IDs, images and creation times. No live wallet approval was exercised on this build.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v14-641224b94bc998502b9cf35db9ace6f83e79f0f9.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## Devnet QA referral minimum release 4a64b6b0 — 17 December 2026

Release `4a64b6b0b3b56ab3931c4b9d9b4a1a7cbb0174d4` (image `sha256:8644831e567b224c2b2680258841d21bb9a7c2b25eb2de3f9108b21c6660cf56`) replaced `fdba32300553de684d08949606dae3ed20ecf95d`. The change: `FUNDED_DEVNET_QA_REFERRAL_MIN_LAMPORTS` (Devnet only, with `FUNDED_DEVNET_QA_MINIMUMS_ENABLED`, must be below 0.001 SOL) lowers the creator-fee referral claim minimum. `/api/referral-claims` reports `minimumClaimLamports`; the claim buttons, notes and the referral e2e flow use it. Without the setting, and on Mainnet, the minimum stays 0.001 SOL.

Compose change in the same switch: `FUNDED_DEVNET_QA_REFERRAL_MIN_LAMPORTS=50` on `app`, below the smallest test-sized reward (83 lamports), so the referral e2e flow pays out instead of only proving the refusal.

Same procedure: running tip (13 occurrences of `fdba3230…`), LF `git archive` (sha256 `26d2bf19…3799`), `build-remote.sh` (`7879298b…6660`), the same five services recreated with `--no-deps --no-build --pull never`. Verified `/api/status` `4a64b6b0…`, `/api/health` 200, app and agency worker on `172.24.0.3` and `172.24.0.5`, all seven `richpad-*` containers unchanged.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v12-fdba32300553de684d08949606dae3ed20ecf95d.json   up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## TEST18 added to the QA coin list — 17 December 2026

Owner-requested config change, no new image. TEST18 (`6ttcEHDG6KzEyQRUq3CApyTPh5sCKJFUcCcrzTtqHYpM`) had 0.00255 SOL of creator fees accrued, below the standard 0.01 SOL collection minimum for coins outside the QA list, so it had no collections, settlements or X reward. It was appended to `FUNDED_DEVNET_QA_HOLDER_MINTS` and `FUNDED_QA_HOLDER_MINTS` on `app`, and to `FUNDED_DEVNET_QA_HOLDER_MINTS` on `fee-collector-e2e`. No other value changed: this was checked against the full file. The running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json` was edited in place while the image stayed `4a64b6b0…`, which another session deployed. Only `app` and `fee-collector-e2e` were recreated, with `--no-deps --no-build --pull never`.

Result: the next pass collected 2,550,162 lamports (collection `MQDzDuB7cu…`), and settlement finalized at 07:56:07 UTC with 255,016 lamports for the X account. The app stayed healthy on `172.24.0.3`, and all `richpad-*` containers were unchanged.

Rollback (restores the list without TEST18):

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v15-before-qa-test18.json \
  up -d --no-deps --no-build --pull never app fee-collector-e2e
```

## Co-signed X approval fix 1b24e760 — 17 December 2026

Release `1b24e76077ae8deee0de648f4839f63ea645e316` (image `sha256:14a4839329271f682b2795518a16e7f7558b7f604e2571be8b183d985d73e277`) replaced `4a64b6b0b3b56ab3931c4b9d9b4a1a7cbb0174d4`, which another session deployed. `a39c6d8b` fixes an issue with app-first X claims. The public X approval check (`server/x-wallet-public-response.mjs`) only exposed fully unsigned approvals, so it refused every co-signed X funding or payout approval with "could not be bound to the exact receiving wallet", and the claim stayed pending. It now exposes a co-signed approval when the app signature verifies against the exact message and the wallet slot is still empty, and passes `authorityPresigned` so the browser keeps its blockhash. `1b24e760` adds it to the writer census. The creator, creator-referral and trading-referral claim paths were checked and needed no change. Pair-token claims are not wired to an execution service, so they cannot run.

Same procedure as `fdba3230`. The tip still carries the TEST18 QA list change (checked after the switch), and the LF archive sha256 is `13b05923…525d`. Five services were recreated. Verified: `/api/status` reports `1b24e760…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, all five containers are healthy on their reserved addresses, and `richpad-*` is unchanged.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v16-4a64b6b0b3b56ab3931c4b9d9b4a1a7cbb0174d4.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## X approval sent on arrival 8efd9b02 — 17 December 2026

Release `8efd9b02b48ee67fde9a408c7c0c09ae46f6a51a` (image `sha256:f29f82d036370935899b2c6f4d4f25406a6bca5d6fbfe3ca246aaf63a543a7e7`) replaced `1b24e76077ae8deee0de648f4839f63ea645e316`. It fixes repeated wallet prompts for X claims. A co-signed approval's Devnet blockhash lives about 35 s, but the signed request re-ran every claim check before the send: settlement, policy, funding and fee proofs, at 2–5 s per RPC call through the gateway. The approval therefore arrived expired and was renewed (logs showed `x_wallet_presigned_draft_renewed` about every 42 s). Now the X batch claim entry broadcasts an exact co-signed approval as soon as the request arrives (`server/x-wallet-early-send.mjs`, log event `x_wallet_approval_sent_early`). The phase transport then archives it first, from the request body or from the remembered approval. This release also includes the uncommitted transport fast path from the stopped session.

Same procedure as `1b24e760`: running tip (13 occurrences), LF `git archive` (sha256 `5c483757…d898`), unchanged `build-remote.sh` (`7879298b…6660`), the same five services recreated with `--no-deps --no-build --pull never`. Verified: `/api/status` reports `8efd9b02…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, all five containers are healthy, app and agency worker are on `172.24.0.3` and `172.24.0.5`, TEST18 is still on the fee collector's QA list, and `richpad-*` is unchanged. No live wallet approval has been exercised on this build yet.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v17-1b24e76077ae8deee0de648f4839f63ea645e316.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## X claim shows paid sooner 04d2f0dc — 17 December 2026

Release `04d2f0dcd8d9ea0a8bbafe98646a620c2970173c` (image `sha256:13d661c75108d627825160924d886cbaa0bf3798061f82fe7f52598e3d1a9e1a`) replaced `8efd9b02b48ee67fde9a408c7c0c09ae46f6a51a`. On `8efd9b02` the TEST18 and TEST17 payouts landed about one second after approval, and the server recorded them as paid 31–37 s later. The panel still waited about 160 s and then showed "Claim status pending". The approved combined-claim request resumed the single claim, got its paid result and then answered 409 "No ready X rewards". The browser took that 409 as still finalizing and kept checking again. Changes:

- `04d2f0dc` answers with the resumed claim's paid result.
- `ade4a602` shows "Paid" in the claim dialog once Solana reports the wallet-signed payout confirmed without error. The server's finalized result replaces that message.
- `9b687a47` re-pins `wallet-claim.js` in the writer census.

Same procedure: running tip (13 occurrences), LF `git archive` (sha256 `3d9af057…482b`), `build-remote.sh` (`7879298b…6660`), and the same five services recreated with `--no-deps --no-build --pull never`. Verified: `/api/status` reports `04d2f0dc…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`. All five containers are healthy on `172.24.0.3` and `172.24.0.5`, the new copy is in `/app/dist`, and `richpad-*` is unchanged. Rollback file: `compose.candidate.v18-8efd9b02b48ee67fde9a408c7c0c09ae46f6a51a.json`.

## Manual payout claims fixed 11f0db34 — 18 December 2026

Owner-approved during the Devnet end-to-end test. Three releases replaced `04d2f0dcd8d9ea0a8bbafe98646a620c2970173c`, each with the same procedure (running tip, 13 revision occurrences, LF `git archive`, unchanged `build-remote.sh` `7879298b…6660`, the same five services recreated with `--no-deps --no-build --pull never`, `richpad-*` unchanged every time):

- `c85e9f02` (image `sha256:d758bbb4…fba9`) logs `recipient_claim_preparation_failed` when an app-first claim cannot be prepared. Creator and referral payout claims had answered a generic 503 since at least 17 December 08:32 UTC. Same switch: test mints `Bd9X…k1FH` and `81id…s4A` appended to `FUNDED_DEVNET_QA_BONUS_MINTS` on `app` (6 mints, cohort `023a5f7c3062`). Rollback file `compose.candidate.v19-04d2f0dc….json`.
- `6e890b36` (image `sha256:8b9d6717…6972`): the log showed "Funding proof connection is read-only". The bounded proof connection refused `simulateTransaction`, which app-first preparation runs before it co-signs. It is now allowed, since simulation sends nothing. Same switch: `Bd9X…k1FH` appended to `FUNDED_DEVNET_QA_HOLDER_MINTS` and `FUNDED_QA_HOLDER_MINTS` on `app` and `FUNDED_DEVNET_QA_HOLDER_MINTS` on `fee-collector-e2e` (7 mints). Rollback file `compose.candidate.v20-c85e9f02….json`.
- `11f0db34` (image `sha256:5b336b70…6f64`): the wallet-signed claim was then refused with 409 `WALLET_CLAIM_CHANGED`, because the expiry check looked for the older wallet-paid acceptance record. App-first claims (single and combined) are now checked by blockhash lifetime only; the message was already matched to the prepared one. Rollback file `compose.candidate.v21-6e890b36….json`.

Verified on `11f0db34`: creator payout 126,798 lamports (`4wgxNACV…`, replay returned the same payment), referral levels 1–3 (`2ggYTS1g…`, `61vdeeWP…`, `4NsnNAXf…`), daily bonus for window 01:55 paid at 02:01:21 (`3bqvZovp…`), holder periods 01:40 and 02:00 paid to 2 and 3 holders (`XQnGvqwV…`, `3AykuKRw…`).

Rollback to before this work:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v19-04d2f0dcd8d9ea0a8bbafe98646a620c2970173c.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

### Manual claims sent on approval: 31f3a713 (2026-12-18)

Built from `31f3a713` (image `sha256:0c213883…171b`) on top of `11f0db34`. It does not include `a5a17ad3`.

- Creator and referral claims, single and combined: once the wallet approves an app-first claim, the server takes the lifetime from the prepared claim, journals the original and sends it byte for byte. It no longer reads the blockhash, block height or a preflight send first, which took 2–5 s per read through the gateway.
- Trading-fee referral claims journal and send without the blockhash check first. Reconcile already returns an expired claim that never landed to claimable.
- The browser watches the approved transactions and shows "Paid … Confirmed on Solana" once Solana confirms them all without error. The single referral button changes to "Paid". The server's finalized answer still follows.

Verified: `/api/status` reports build `31f3a713…`. `/api/health` returns `ok:true`, and `/api/v3-launch-config` returns `ready:true`. All five recreated containers are healthy, and the app and agency worker kept `172.24.0.3` and `172.24.0.5`. The `richpad-*` containers are unchanged.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v22-11f0db34d67ee7de34d6e927e4b4ac5592fbc526.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## Per-coin holder schedules ef606c6e — 18 December 2026

Release `ef606c6ef9dbd547c2d47f3e931acbb7ac27172f` replaced `31f3a7139a0514d96bb6185d673ad82226a0272e`. It adds `a5a17ad3`: `GET /api/rewards/automatic?mint=` narrows the public schedule list (newest 20) to one coin, and the holder-rewards e2e flow uses it. Other coins' five-minute QA periods had pushed a coin's paid periods out of the list. Same procedure (13 occurrences, five services, `--no-deps --no-build --pull never`, `richpad-*` unchanged). QA lists unchanged. Verified: `?mint=Bd9X…` shows its paid 01:40 and 02:00 periods, the holder-rewards flow observes the paid schedule, and a creator payout on this build paid 143,175 lamports (`2EA9hHoD…`). Rollback file: `compose.candidate.v23-31f3a713….json`.

## Status page rules 8baa94db — 18 December 2026

Release `8baa94dbc2ebfa4c73e4baad387613f8dd38de2c` replaced `ef606c6ef9dbd547c2d47f3e931acbb7ac27172f` (frontend only, same procedure, `richpad-*` unchanged). The public status page and the admin Service status table reported working services as degraded: daily bonus (common-usd-v2 never reports a verified pool; now judged by the payout worker), settlement proofs (a timed-out re-read after a verified result; now "rechecking"), buyback (showed Checking on every background refresh), and the indexer label ("newest" launch, not "last sync"). Verified: all seven rows Operational once warm (analytics answers 503 for about 30 s after a restart). Rollback file: `compose.candidate.v24-ef606c6e….json`.

### Pending creator and referral payouts finished in the background: df3ea50f (2026-12-18)

Built from `df3ea50f` (image `sha256:67a9eacf…1315`) on top of `8baa94db`. It also carries the undeployed commits `dfa6e59f` (tests) and `7e177a3f` (holder list size filter).

Since `31f3a713`, a creator or referral claim is sent the moment the wallet approves it, so the request usually answers before Solana finalizes the payout. The row stayed `verification-pending` until the person claimed again. As a result, the Rewards page showed "Claim in progress" for the paid $TEST18 creator fee (`53MJMg3J…`, finalized 06:29:02Z). The new Devnet worker `recipient-claim-reconciler` runs every 15 s. For pending creator and referral payouts with a saved signature, it runs the same recovery as a repeated claim. It never sends or replaces a transaction.

Verified: `/api/status` reports build `df3ea50f…`. `/api/health` returns `ok:true`, and `/api/v3-launch-config` returns `ready:true`. All five containers are on the new image. The app and agency worker kept `172.24.0.3` and `172.24.0.5`, and `richpad-*` is unchanged. The worker role log lists `recipient-claim-reconciler`. Its first pass logged `recipient_claim_reconciled` for $TEST18, and the row is now `finalized`.

Rollback:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v25-8baa94dbc2ebfa4c73e4baad387613f8dd38de2c.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## Paid boost shown right after payment 7ea42ed9 — 18 December 2026

Release `7ea42ed9a5129e2664c86587137048b7b34da55b` replaced `df3ea50fae32d9505b55e2c781ca656a774a9462` (same procedure, five services, `--no-deps --no-build --pull never`, `richpad-*` unchanged; built from `git archive` of the commit, not the working tree). It carries:

- `7ea42ed9`: after a boost payment the dialog showed Active boosts "None" and an empty Payment history, because it re-read the shared `/api/boosts` list that the live snapshot cache serves up to 30 s old. It now keeps the uncached per-coin total (`/api/boosts?mint=`) for two minutes and re-reads that coin's history until the new receipt appears. Adds `tests/confirmed-boosts.test.mjs` (registered; `npm test` 114 cases).
- `ac5ae69e` (creator card thread): redesigned creator directory card.

Not included: `f8086ba7` (referral invite link), which waits for its own approval. Verified: `/api/status` reports `7ea42ed9…`, `/api/health` `ok:true`, all five containers healthy on the reserved IPs. Rollback file: `compose.candidate.v26-df3ea50f….json`.

## Referral invite after a wallet switch f8086ba7 — 18 December 2026

Release `f8086ba7c4b69646950e832e159812ddef8b116d` (image `sha256:e1bf7cdf…3095`) replaced `7ea42ed9a5129e2664c86587137048b7b34da55b` (frontend only, same procedure: 13 occurrences, the same five services with `--no-deps --no-build --pull never`, `richpad-*` unchanged). An invite link opened while the inviting wallet was still connected was skipped as self-referral and never read again after switching to a new wallet, so the new wallet signed in without its referral being saved (seen for `2WUp…2Y4G` at 06:44 UTC). The link is now read again when a different wallet connects. The "My referral list" text now explains that a referral is recorded at sign-in, not at connect, and that the list belongs to the connected wallet. Verified: `/api/status` reports `f8086ba7…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, app and agency worker on `172.24.0.3` and `172.24.0.5`, new text in `/app/dist`. Rollback file: `compose.candidate.v27-7ea42ed9….json`.

## ECOYS1 (bYJYt…KHM) added to the bonus and QA holder lists — 18 December 2026

Owner-approved config change at 09:33 UTC, no new image. The owner chose this instead of all-coins mode; `FUNDED_DEVNET_QA_ALL_MINTS` stays unset. From 02:01 UTC no 5-minute bonus snapshot had a source: none of the six bonus coins had collected creator fees, so no pool existed and no creator, trader or referrer could rank. The actively traded coin `bYJYtLLmnVwWsT3Rp7b6Caz4R5c2BzMJ8ddXZzL9KHM` held 3,937,170 lamports uncollected. That was below the standard 0.01 SOL minimum, because the coin was on no QA list.

Changes:
- `bYJYt…` appended to `FUNDED_DEVNET_QA_BONUS_MINTS` on `app` (6 → 7).
- `bYJYt…` appended to `FUNDED_DEVNET_QA_HOLDER_MINTS` on both `app` and `fee-collector-e2e` (7 → 8, the maximum). The two lists stay identical.

No other value changed: three lines differed in a sorted full-file diff. The running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json` (image `f8086ba7…`) was edited in place after being copied to `compose.candidate.v28-pre-bonus-bYJYt-20261218T093318Z.json`. Only `app` and `fee-collector-e2e` were recreated, with `--no-deps --no-build --pull never`, and `richpad-*` was unchanged. The later `8c4b0a20` release started from this tip and kept the change.

Old values:
- `app` bonus list: `EUqKM…,79w9f…,9M1jY…,6f4Jp…,Bd9Xb…,81idw…`.
- Holder list on `app` and `fee-collector-e2e`: `EUqKM…,79w9f…,9M1jY…,6f4Jp…,7a5V6…,6ttcE…,Bd9Xb…`. The full addresses are in the v28 file.

Result: the fee collector collected 3,937,170 lamports at 09:33:35 UTC (collection `2BXGfLQR…`). Settlement `3vhASyTe…` finalized with 157,487 community lamports, the bonus source. The new bonus list opened a new cohort, `5705525246ec`. That cohort backfills its last 24 five-minute windows, three per worker tick, before it reaches the 09:30 window, so its first paid snapshot came about 25 minutes after the change. The settlement landed in window `qa5m:2026-12-18T09:35:00Z@5705525246ec`, which was snapshotted at about 09:58 UTC. In that window, creator `JDfiv…N5XV` ranked first with 26,248 lamports (50% of the creator third), and the remaining 131,239 lamports were retained. The window had no trader or referrer candidates. The creator bonus was paid at 09:59:18 UTC in transaction `3wKSDpGv…`.

Rollback: do not reuse the v28 file, because it also carries the older `f8086ba7` image. Instead, remove `bYJYtLLmnVwWsT3Rp7b6Caz4R5c2BzMJ8ddXZzL9KHM` from the three lists in the current tip (back up the tip first), then run:

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json \
  up -d --no-deps --no-build --pull never app fee-collector-e2e
```

## Rewards page overview 8c4b0a20 — 18 December 2026

Release `8c4b0a200c89750c3a1f5919e826b7ad3dd7b5d9` (image `sha256:e8602ea2…f066`) replaced `f8086ba7c4b69646950e832e159812ddef8b116d`. Same procedure: started from the running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json` (which already carried the 09:33 `v28-pre-bonus` change), 13 occurrences replaced, the same five services with `--no-deps --no-build --pull never`, `richpad-*` unchanged; built from `git archive` of the commit. It is the merge of `claude/rewards-option-c` into main and also carries `882526aa` (airdrop page opens the token page from its logo and symbol). It does not carry the later `e9c92677` (link previews).

- `16477645`: the Rewards page shows a totals sidebar (Ready to claim with Claim all, Claimed and Upcoming, By category bars, Next payout times) and four category cards (Creator fees, X account rewards, Holder rewards, Referral rewards) instead of the Earnings/History tabs. Each Claim presses the category's existing claim button; Claim all runs them one after another. `/api/creator-claims` and paid `/api/referral-claims` rows now include `recordedAt` (the fee collection's time).

Verified: `/api/status` reports `8c4b0a20…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, all five containers healthy, app and agency worker on `172.24.0.3` and `172.24.0.5`. The live Rewards page shows the new layout with no console errors and no overflow at 375 px; the public payment history has the holder payout fields the Holder card reads. Not checked with a connected wallet. Rollback file: `compose.candidate.v29-f8086ba7….json`.

Airdrop token links (`882526aa`, part of this release) checked live at 09:55 UTC: on `#airdrops`, clicking the TEST19 card's logo opened `/token/EuncRbVJ…JXzt`, and clicking the ECOYS1 card's symbol opened `/token/bYJYtLLm…KHM`. "View airdrop" still opens the details panel, and the details title links the symbol. The `f8086ba7` referral text is in the live bundle; the wallet-switch path itself was not re-run. A separate image `funded-vip-devnet:882526aad35fdff9e3947380957f81b2406c9044` (`sha256:d99b3cfd…2337`, source in `/opt/funded-vip-devnet/src-882526aa…`) was built for this change but never switched to, because `8c4b0a20` went live first. It can be removed.

## Link preview tags for funded.vip 34525082 — 18 December 2026

Owner-approved. Release `3452508270b767cffb0679e286ef07fa2ff7a1a0` (image `sha256:fcda1b62…d5d5`) replaced `8c4b0a200c89750c3a1f5919e826b7ad3dd7b5d9`. It is `8c4b0a20` plus `e9c92677` and two deploy-log commits; no other code. Same procedure: running tip `compose.candidate.json`, 13 occurrences replaced (diff showed only the revision), the same five services with `--no-deps --no-build --pull never`, `richpad-*` unchanged; LF `git -c core.autocrlf=false archive` (sha256 `572b262f…fd9a`), `build-remote.sh` `7879298b…6660`.

X showed funded.vip links with an empty image box and richpad.fun text. The shared shell's preview tags pointed `og:image` and `twitter:image` at `https://richpad.fun/og-image.png` and named richpad.fun on every host. Token pages with a signed image added a second `og:image` but kept the shell's `twitter:image`, which X reads first. `e9c92677`: on hosts other than richpad.fun the server rewrites the shell's preview tags to its own origin and name (`server/social-template.mjs` `withSiteSocialOrigin`, applied in `server/page-delivery.mjs`). A token page with its own image drops the banner tags and sends that image as `og:image` and `twitter:image` (`summary` card). On richpad.fun the output is byte-identical.

Verified as `Twitterbot/1.0`: `/` serves `og:site_name` funded.vip and `og:image`/`twitter:image` `https://funded.vip/og-image.png` (`summary_large_image`), and `/og-image.png` returns 200 `image/png` (93,478 bytes, 1200×630). `/token/EuncRbVJ…JXzt?ref=FND-DB506231C14B&src=x` serves the title "test 19 test 19 (TEST19) | funded.vip" and `og:image`/`twitter:image` `https://funded.vip/devnet-images/EuncRbVJ…JXzt` (200 `image/webp`). `/api/status` reports `34525082…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, and the app and agency worker are on `172.24.0.3` and `172.24.0.5`. richpad.fun still serves its own tags. X caches a card per URL for about 7 days. An unused image `funded-vip-devnet:4f1efcd8…` (the same fix on `f8086ba7`, superseded) can be removed. Rollback file: `compose.candidate.v30-8c4b0a20….json`.

## Rewards details by category as tabs 6d1eadcf — 18 December 2026

Owner-approved. Release `6d1eadcff26c7d4863d4618114420a74cf655554` (image `sha256:24928e97…8092`) replaced `3452508270b767cffb0679e286ef07fa2ff7a1a0`. It is the main tip: `34525082` plus `2c7af97c` (merged as `0701a510`) and deploy-log commits; no server code. It keeps the `e9c92677` link-preview tags. Same procedure: running tip `compose.candidate.json`, 13 occurrences replaced (diff showed only the revision), the same five services with `--no-deps --no-build --pull never`, `richpad-*` unchanged; LF `git -c core.autocrlf=false archive` (sha256 `88a9f42c…214f`), `build-remote.sh` `7879298b…6660`.

- `2c7af97c`: "Details by category" on the Rewards page is one panel with four tabs (Creator fees, X account rewards, Holder rewards, Referral rewards), each showing that category's full panel inline. Tabs carry an unclaimed-coins badge (Holder shows "Auto"), arrow/Home/End keys move between them, and each overview card's "Full history" link (`#payments/creator|x|holders|referrals`) selects its tab and scrolls to it. `#payments/referrals` is a new route.

Verified: `/api/status` reports `6d1eadcf…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, all five containers healthy, app and agency worker on `172.24.0.3` and `172.24.0.5`. As `Twitterbot/1.0`, `/` still serves funded.vip `og:image`/`twitter:image` and `/token/EuncRbVJ…JXzt` its own `twitter:image`. On the live page (no wallet): four tabs, clicking and arrow keys switch panels, all four Full history links open the right tab, at 375 px the selected tab stays in view and nothing overflows. `/api/evidence/payment-history` and `/api/analytics/summary` returned 503 "refreshing" for about 5 minutes after the restart while the live snapshot refilled, then 200. Not checked with a connected wallet. Rollback file: `compose.candidate.v31-34525082….json`.

## funded.vip preview banner 37c5cebe — 18 December 2026

Owner-approved ("fix any remaining issues" on the X preview). Release `37c5cebeb1d1ae6e5fac67ef773a221a627c37dd` (image `sha256:d6493e35…9eb1`) replaced `6d1eadcff26c7d4863d4618114420a74cf655554`. It is `6d1eadcf` plus one deploy-log commit and `37c5cebe`, with no other code. Same procedure: running tip, 13 occurrences replaced (diff showed only the revision), the same five services recreated with `--no-deps --no-build --pull never`, `richpad-*` unchanged, LF archive (sha256 `ec701d72…d7e8`), `build-remote.sh` `7879298b…6660`.

`37c5cebe` adds `public/og-image-funded.png`, a 1200×630 banner with the wolf mark and "funded.vip" in the `og-image.png` layout. On hosts other than richpad.fun the preview tags point at `/og-image-funded.png` and `/og-image.png` answers with it. richpad.fun output is unchanged.

Verified as `Twitterbot/1.0`: `/` and a token without its own image (`/token/bYJYtLLm…KHM`, "E2E x coys1 (ECOYS1) | funded.vip") serve `og:image`/`twitter:image` `https://funded.vip/og-image-funded.png`, which returns 200 `image/png` (395,807 bytes). The TEST19 page keeps its own logo. Its title "test 19 test 19 (TEST19)" is the token's real registered name ("test 19 test 19"), not a doubled template. Cloudflare still serves the old `/og-image.png` from its edge cache (`s-maxage=604800`) until that copy expires; the origin returns the new banner (`?v=2`). No tag uses that URL. `/api/status` reports `37c5cebe…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, and the app and agency worker are on `172.24.0.3` and `172.24.0.5`. Rollback file: `compose.candidate.v31-6d1eadcf….json`.

## Airdrops ledger page 3460c508 — 18 December 2026

Owner-approved (decision card "Deploy to funded.vip"). Release `3460c508a42f9eea7732588e22a4ff027ce49f56` (image `sha256:f81af890…6987`) replaced `37c5cebeb1d1ae6e5fac67ef773a221a627c37dd` at 16:25 UTC. It is `37c5cebe` plus one deploy-log commit and `3460c508`; browser code only, no server change. Same procedure: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, 13 occurrences replaced (diff showed only the revision), the same five services recreated with `--no-deps --no-build --pull never`, `richpad-*` unchanged (7 containers), LF archive (sha256 `6c401885…7d8f`), `build-remote.sh` `7879298b…6660`. No other build or deploy was running.

- `3460c508`: `#airdrops` is one ledger table. Header with a white title and "How airdrops work" link, a one-row "Your airdrops" wallet bar, four count tiles (total, delivering, awaiting migration, closed), tabs All / Awaiting migration / Delivering / Closed with search, rows with status pill, allocation, eligible wallets, delivered % bar, migration date and View. View opens the detail under its row (links, CA/Wallet copy, watch and share moved there). Coin holder SOL rewards and Verification & history open from two cards; empty placeholder modules stay hidden. Phone: stacked rows with a delivered bar, three tiles, scrolling tab pills.

Verified: `/api/status` reports `3460c508…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, all five containers healthy, app and agency worker on `172.24.0.3` and `172.24.0.5`. On the live page (no wallet) at 1440 px and 375 px: 28 airdrops, tiles 0 delivering / 22 awaiting / 6 closed, Closed tab 6 rows, EHQMHG shows Delivered 100% (28 / 28 wallets) and its detail opens under the row, empty search reads "No airdrops match your search.", Verification shows the trust checks and Top airdrops, no page errors, nothing wider than 375 px. In the first minutes after the restart `/api/airdrops/reserves` was slow, so the rows showed "Status pending" and the tiles "—" until it answered. Not checked with a connected wallet. Rollback file: `compose.candidate.v32-37c5cebe….json`.

## Headline focus ring and Portfolio USD values 2659217a — 19 December 2026

Owner-approved (decision card "Deploy to funded.vip", 01:45 UTC). Release `2659217a71ee656efb7183a83f397cb4549bf24f` (image `sha256:3cf9bfb4…3488`) replaced `3460c508a42f9eea7732588e22a4ff027ce49f56` at about 01:58 UTC. It is `3460c508` plus the deploy-log commit `f77ea910`, `2cdc25d2` and `2659217a`; browser code only. Same procedure: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, 13 occurrences replaced (diff showed only the revision), the same five services recreated with `--no-deps --no-build --pull never`, `richpad-*` unchanged (7 containers), LF archive (sha256 `bccf872e…e1cd`), `build-remote.sh` `7879298b…6660`. No other build or deploy was running.

- `2cdc25d2`: route headings (and other `tabindex=-1` focus targets) draw no outline when focused after navigation; iOS Safari had drawn the gold 3px focus ring around every page headline. Controls keep their keyboard ring.
- `2659217a`: Portfolio prices every holding it can: $RICH from its verified pool, Explore curve/pool prices, else the holding's own Pump curve or canonical PumpSwap pool (SOL-quoted only), times the shared SOL/USD quote. Total no longer shows "≥"; the status line says "N without price".

Verified: `/api/status` reports `2659217a…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, all five containers healthy, app and agency worker on `172.24.0.3` and `172.24.0.5`. Live at 1440 px and 375 px after keyboard navigation: Explore, Home, Airdrops and Rewards headlines focused with no outline (before the switch: solid 3 px); a tabbed link still shows its 2 px ring. The live bundle carries the new Portfolio code; the pricing module priced 12 of 13 holdings of a Devnet test wallet. Not checked with a connected wallet. Rollback file: `compose.candidate.v33-3460c508….json`.

## Referral page number colours 80b8be8f — 19 December 2026

Owner-approved. Release `80b8be8f2a79520c282a82599f2fc363272bde8b` (image `sha256:68128ed4…2b49`) replaced `2659217a71ee656efb7183a83f397cb4549bf24f`. It is `2659217a` plus `546fd39a` (merged as `74cdaf4e`) and one deploy-log commit; no server code. Same procedure: running tip `compose.candidate.json`, 13 occurrences replaced (diff showed only the revision), the same five services with `--no-deps --no-build --pull never`, `richpad-*` unchanged; LF `git -c core.autocrlf=false archive` (sha256 `2b4ca7ec…146d`), `build-remote.sh` `7879298b…6660`.

- `546fd39a`: on the Referral page each figure gets its own existing colour through the metric-accent roles (`src/features/experience/metric-accents.js`): Direct 0.6% `--fv-accent`, Second level 0.25% `--fv-info`, Third level 0.15% `--fv-success`; Paid rewards `--fv-success`, Qualified creators `--fv-info`, Conversion rate `--fv-violet`. The "—" placeholder stays muted. Plain CSS could not do this, because that script sets each figure's colour inline.

The owner saw white numbers at 02:05 UTC because this release was still uploading (the site was on `2659217a`). Caching is not involved: `/` is `Cache-Control: no-store`, assets are content-hashed, and `sw.js` caches nothing.

Verified: `/api/status` reports `80b8be8f…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, all five containers healthy, app and agency worker on `172.24.0.3` and `172.24.0.5`; funded.vip `twitter:image` unchanged. On `#referrals` at 375 px and 1440 px, in the browser that had the old build open and in a fresh Playwright profile, the rates show orange/blue/green with no horizontal overflow. With no wallet the stats show a muted "—"; with values set in the page (0.0000 SOL / 0 / 0%) they turn green/blue/violet. `/api/evidence/payment-history` and `/api/analytics/summary` returned 503 "refreshing" for a few minutes after the restart while the live snapshot refilled. Not checked with a connected wallet. Rollback file: `compose.candidate.v34-2659217a….json`.

## Menu taps keep fresh page data bf014902 — 19 December 2026

Owner-approved ("Do it"). Release `bf014902176c930f62cf8a35328acd1e64fb07ab` (image `sha256:2171488a…8818`) replaced `80b8be8f2a79520c282a82599f2fc363272bde8b` at 03:00 UTC. It is `cf6023eb` plus the change of `f1da689c` only; it does **not** carry `90cc57fc` (Referral/Rewards sign-in), whose separately built image was not switched to. Rebuild from main before shipping that, or this fix is undone. Same procedure: running tip `compose.candidate.json`, 13 occurrences replaced, the same five services with `--no-deps --no-build --pull never`, `richpad-*` unchanged (7 containers); LF archive (sha256 `5b9e8d32…8250`), `build-remote.sh` `7879298b…6660`. The server had 4 GB free, so 36 day-old `/tmp/funded-vip-src-*.tar.gz` uploads were deleted first.

- `f1da689c`: route pollers (`route-polling.js`) no longer load again on every route change. A menu tap loads only when the poll has no successful result from its last interval for the same key (connected wallet for the two Portfolio pollers); a load in progress finishes when the page is left. `refresh()`, tab return and reconnect still load at once.

Verified: `/api/status` reports `bf014902…`, `/api/health` `ok:true`, app and agency worker on `172.24.0.3` and `172.24.0.5`. Two rounds of Explore → Portfolio → Rewards → Create → Home, 4 s apart: second-round Explore 0 and Portfolio 0 API calls (before: 10 and 5), Home 4 (before: 13). `buyback-worker-e2e` stayed unhealthy and `/api/v3-launch-config` `ready:false`: `POST /api/buyback/worker-heartbeat` fails with `EEXIST` on `/app/data/automatic-rewards.json.lock`, written `pid=6 host=b769cf5975b2 startedAt=2026-12-19T02:14:59Z` by the previous (`80b8be8f`) container and never released. With the owner's approval it was moved aside at 03:15 UTC (copy kept as `automatic-rewards.json.lock.stale-b769cf5975b2`); the new app then wrote the ledger and cycled its own lock, the worker turned healthy (0 failures) and `/api/v3-launch-config` returned `ready:true` at 03:16. Rollback file: `compose.candidate.v35-80b8be8f….json`.

## Contact support, metric colours and referral sign-in 76bf9ea4 — 19 December 2026

Owner-requested ("deploy all code changes to dev net"). Release `76bf9ea4d37311c513599342fa15dfbdc9f6e212` (image `sha256:cc020012…05d8`) replaced `bf014902176c930f62cf8a35328acd1e64fb07ab` at 03:37 UTC. It is the local main tip and carries everything committed since `bf014902`: `90cc57fc` (Referral/Rewards sign-in where the prompt is), `8b24c8a6` (merged as `4c1afb4c`, one metric colour system), `04726fa1` and `9dd776a1` (Contact support page and admin replies, also allowed on Mainnet), `76bf9ea4` (support replies need no admin email code), plus deploy-log commits. No schema, env or secret change; the gateway did not change. Uncommitted checkout edits (`scripts/devnet-e2e/recipient-claim.mjs`, `docs/ui-review/`) were not included.

Same procedure: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, 13 occurrences replaced (diff showed only the revision), the same five services recreated with `--no-deps --no-build --pull never`, `richpad-*` unchanged (7 containers); LF `git -c core.autocrlf=false archive` (sha256 `1cbe4d34…942f`), `build-remote.sh` `7879298b…6660`. Older `/tmp/funded-vip-src-*.tar.gz` uploads (except `80b8be8f`, `bf014902`) were deleted first to free disk (6.9 → 8.5 GB).

Verified: `/api/status` reports `76bf9ea4…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, `/api/support/config` `enabled:true`. All five containers healthy with zero failing checks, app and agency worker on `172.24.0.3` and `172.24.0.5`. The reward ledger lock belongs to the new app container (no stale lock this time), and `buyback-worker-e2e` logged no heartbeat errors. "Contact support" is in the served bundles. Rollback file: `compose.candidate.v36-bf014902….json`.

## Holder carry-forward on 737e59d4 — 19 December 2026

Owner-approved (decision card "Deploy PR 58 to funded.vip with holder carry-forward turned on?" → "Deploy and turn it on"). Release `737e59d41de644a55cad7d1f17970a0eee8b5d69` (image `sha256:da57c742094f5d9379ad258f4d2412c363ab37351dda4cfdbed937ffe8bf8cdc`) replaced `76bf9ea4d37311c513599342fa15dfbdc9f6e212` at 04:15 UTC. It is `main` `76bf9ea4` plus PR 58 (branch `claude/project-thread-ju4xb0`): `09eb092a` (carry small holder shares forward per holder instead of paying dust) and `737e59d4` (Airdrops ledger hides the search when no airdrops are listed). Server change: `server/holder-carry.mjs` (new), `server/reward-scheduler.mjs`, `server/v3-automatic-payment-proof.mjs`. The gateway did not change.

Config change in the same switch: `FUNDED_HOLDER_CARRY_FORWARD=true` on `app` only, because `app` is the only service that builds holder schedules (the holder reward worker and the funding, X-claim and batch-disbursement routes all run there; the four workers never construct the scheduler). `FUNDED_HOLDER_CARRY_MIN_LAMPORTS` is unset, so the 0.001 SOL default applies: a holder's SOL share below it stays in the reward vault, recorded as `carry.out` on its schedule, and is paid with that holder's later share once the total reaches 0.001 SOL. Schedules prepared before the switch carry nothing.

Same procedure: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json` (sha256 `a30a0045…d5a`, 13 occurrences of `76bf9ea4…`), LF `git -c core.autocrlf=false archive` (sha256 `1d51d559…9f01`), `build-remote.sh` `7879298b…6660`, both hash-checked on the server. Switch script `tmp/carry-deploy/switch.sh` (dry run first): a sorted diff of the normalized compose showed 27 lines, the 13 revision swaps and `FUNDED_HOLDER_CARRY_FORWARD: "true"`, nothing else. The same five services were recreated with `--no-deps --no-build --pull never`; `richpad-*` unchanged (7 containers). No other build or deploy was running.

Verified: `/api/status` reports `737e59d4…` on `devnet`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`. All five containers healthy, 0 restarts, 0 failing checks; app and agency worker on `172.24.0.3` and `172.24.0.5`. `FUNDED_HOLDER_CARRY_FORWARD=true` is set in `app` and in none of the other four. The first holder worker pass logged `v3_holder_reward_tick` `idle` (6 captured, 0 submitted) with no errors; no error lines in any of the five containers (the fee collector's matches were its `"settlementErrors":0` status). No carry has been observed on a live payout yet. Rollback file: `compose.candidate.v37-76bf9ea4….json` (it also removes the variable):

```bash
docker compose -p funded-vip-devnet -f /opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.v37-76bf9ea4d37311c513599342fa15dfbdc9f6e212.json \
  up -d --no-deps --no-build --pull never app agency-buyback-worker fee-collector-e2e buyback-worker-e2e price-signer-e2e
```

## PRs 60–66 7e87e143 — 19 December 2026

Owner-requested ("Merge all code changes and deploy to Devnet"). Release `7e87e143400e027e58a2ff265756fae15a408923` (image `sha256:ec5b2ecd…b3e5`) replaced `0e6d97d24cedbd8909fb0487ffdac3ce9c7d8e41` at 05:43 UTC, after the Devnet e2e runs finished at 05:40. It is main after merging PRs 60 (sign in on wallet connect, 7-day sign-in), 61 (hide Upcoming), 62 (claim button stages), 63 (creator fee claimed time), 64 (compact paid X rows), 65 (RICH balance on Airdrops) and 66 (double boost durations). `npm run check`, 126 tests and the build passed. The gateway did not change.

Same procedure: running tip `/opt/richpad/devnet-financial-9fde49dc-20261216/compose.candidate.json`, 13 occurrences replaced (diff showed only the revision), `FUNDED_HOLDER_CARRY_FORWARD` stays `"true"`, the same five services recreated with `--no-deps --no-build --pull never`, `richpad-*` unchanged; LF archive (sha256 `1097688a…9816`), `build-remote.sh` `7879298b…6660`.

Verified: `/api/status` reports `7e87e143…`, `/api/health` `ok:true`, `/api/v3-launch-config` `ready:true`, all five containers healthy with zero failing checks, app and agency worker on `172.24.0.3` and `172.24.0.5`, no stale reward ledger lock and no worker heartbeat errors. Rollback file: `compose.candidate.v38-0e6d97d2….json`.
