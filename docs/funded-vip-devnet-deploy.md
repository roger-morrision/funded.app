# Deploying to funded.vip (Devnet)

funded.vip is the **Devnet** test deployment of the app. It runs as the Docker Compose project
`funded-vip-devnet` on the same server as the Mainnet site (66.29.149.166). Mainnet (richpad.fun) runs
beside it as the `richpad-*` containers and **must never be touched** by a funded.vip deploy.

Deploy only when the user asks. Other chat sessions work in this checkout and may deploy too, so always
start from what is running now, never from a remembered compose file.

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
   `npm run check` and `node --test tests/*.test.mjs` pass.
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
