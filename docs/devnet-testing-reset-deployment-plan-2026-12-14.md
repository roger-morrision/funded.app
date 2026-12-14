# Devnet testing reset and deployment plan — 14 December 2026

**Status: source-audited proposal for root review; not an execution record.** This reviewer performed local source reads and an upstream Docker/Moby documentation check only. No SSH, Docker action, live signal, database operation or financial call was performed. Source observed at `bee1b7afbbfd629140a31c5a10c6768c175fd032`; the root must select the final fully verified immutable release separately.

## Authorization and scope

The user's new disposition instruction is: **“not available, you can clear it as it is all testing data”**. In context this authorizes retiring the legacy **Devnet testing generation** and starting a fresh testing generation when the requested historical disposition audit is unavailable. Root will preserve private archives before retirement.

This supersedes the older no-retirement/no-reset constraint for this identified legacy Devnet testing state only. It does not certify a clean drain, prove non-payment or native finality, recover lost memory, authorize Mainnet changes, alter an on-chain program, transfer funds, remove cryptographic policy/limits, or resurrect closed/consumed cases. Record the disposition as **owner-authorized testing reset with historical financial outcomes unconfirmed**, not `reward_ledger_drained`.

The other protections in [the safety addendum](funded-vip-devnet-deploy.md#current-safety-addendum--13-december-2026) remain: fresh per-service baseline, immutable source/image, protected secrets, preserved Mainnet runtime and six explicit private-IP reservations. Historical password-login/activation/rollback examples do not become compatible merely because reset is now authorized.

## Immutable boundaries and required packet

Before touching the runtime, root prepares one private packet with:

- The exact user instruction, scope, generation ID, executor, timestamps and retirement disposition.
- Fresh full-ID inventory of the six paused Devnet services (app, fee collector, buyback worker, agency-buyback worker, gateway and price signer), old primary PID/start/cgroup identity, bridge processes, DB/cache/tunnel/recovery-hold and every Mainnet service. Capture Docker/Compose versions, restart policies, full destination-keyed mounts, secret/config references, ports, aliases, all endpoints and per-service Compose provenance. Do not print secret values.
- The final 40-character revision, archive/image/frontend digests, source/security/build/native checks and an honest list of unavailable financial flows. A source with paired execution blocked is not “all Devnet flows functional.”
- Protected pre-retirement and post-retirement PG/FILE snapshots with hashes, restore rehearsal results and explicit consistency boundaries; runtime writable-layer/config/image preservation where needed. Container export does not include mounted volume contents. Preserve originals, lock/temp files, source-fence/control records and uncertainty privately. In-memory promises are not preserved by an ordinary database/filesystem backup.
- The exact fresh database/role/secret-file names, generation-specific FILE/cache paths, minimal seed manifest, candidate/hold/rollback configurations and allowed runtime differences. No shared database URL, volume, key or endpoint may be inferred from its name.
- A Mainnet before/after preservation matrix covering IDs, image/start times, mounts, networks, secret references and health, plus unchanged Mainnet database/storage identities and admission settings.

Use a unique generation, for example `devnet-test-20261214T<UTC>-<rev12>`. Names below are templates, not confirmed remote paths or executable commands.

## Preserve these six reservations

| Physical network | Compose service | Explicit IPv4 |
| --- | --- | --- |
| `funded_vip_devnet_database` | `db` | `172.24.0.2` |
| `funded_vip_devnet_database` | `app` | `172.24.0.3` |
| `funded_vip_devnet_database` | `rpc-gateway` | `172.24.0.4` |
| `funded_vip_devnet_database` | `agency-buyback-worker` | `172.24.0.5` |
| `funded-vip-devnet_rpc-cache` | `rpc-cache` | `172.26.0.2` |
| `funded-vip-devnet_rpc-cache` | `rpc-gateway` | `172.26.0.3` |

Use the pure `validate_live_private_network_reservations` and service-specific `preserve_selected_private_network_reservations` from `scripts/funded-vip-devnet/private_networks.py` against the complete fresh inspection inventory. Preserve explicit IPAM settings, not observed dynamic addresses. Retain existing networks, DB/cache containers, nonnetwork service bindings and unrelated attachments. Capture the complete reservation proof before legacy endpoint removal, then prove the candidate matches it after replacement. Do not recreate networks/volumes or attach a parallel candidate at an occupied fixed IP.

## Ordered execution candidate for root

### 1. Prepare and prove the replacement before retirement

Build from the selected committed archive, pin immutable image IDs and inspect frontend build settings. Keep both server/browser clusters literally `devnet`, Mainnet frontend disabled, the reviewed Devnet program/hash/provider/fee/custody policy and unchanged receiving wallets. Verify genesis/program identity before any signer access.

Render candidate configurations from **each actual service's own current configuration**, preserving all fields except the explicitly approved revision/generation/phase changes. Prepare a usable standalone hold route and rollback packet first. Validate available bytes/inodes against both existing build requirements and the extra archive/new-generation capacity; archive retention must not trigger pruning.

Retain the current public financial-recovery hold during this preparation. Its healthy HTTP means hold availability, not normal application or financial readiness.

### 2. Archive, contain and deliberately retire only the legacy Devnet actors

Take the protected pre-retirement snapshots while the six actors remain paused. Account for external signer/RPC requests already handed off: killing local processes cannot retract them.

Before any termination, independently contain Devnet mutating ingress/egress and external financial actors, using a root-reviewed service/network policy that demonstrably does not affect Mainnet or the hold listener. Disable automatic restart/supervisor recreation for the exact legacy container IDs; preserve their original policies in the packet. Ensure old processes cannot write the new generation even if a stale supervisor attempts a restart.

Use the host Engine's qualified **direct SIGKILL-and-wait path for paused containers**, without a separate unpause or graceful SIGTERM-first interval. Qualify against the actual installed Engine/runtime version and a controlled nonfinancial paused fixture before applying it to the recorded IDs. Upstream Moby v28.3.1 sends the kill before resuming a paused task and waits for exit; this is a version-specific implementation fact, not a claim that the host runs that version. [Moby kill implementation](https://raw.githubusercontent.com/moby/moby/v28.3.1/daemon/kill.go), [Docker kill reference](https://docs.docker.com/reference/cli/docker/container/kill/).

Root may encode the primitive as `docker container kill --signal KILL <verified-legacy-container-ID>` only after that qualification. Do **not** substitute `docker unpause`, `stop`, `restart`, Compose-wide `down`, a global daemon restart or PID-name matching. Terminate the Devnet signer/gateway boundary first, then financial workers and app, under the established containment. Abort on identity drift or a termination/exit-verification error; keep the remaining actors contained.

Verify every selected container is no longer running, restart is disabled, the original PID/start identities and bridge/cgroup processes are gone, and no legacy supervisor recreates them. Record actual exit/events; do not synthesize a graceful-drain event. Preserve stopped-container/writable-layer evidence before Compose replacement can remove it. Take post-retirement PG/FILE snapshots to capture final database rollback/commit/publication outcomes without declaring them native financial outcomes.

### 3. Create a fresh isolated Devnet data generation

Keep the existing PostgreSQL server/container and its `172.24.0.2` reservation. Provision a **new empty database** such as `funded_devnet_test_20261214_<rev12>` and a separately scoped application role/secret. Do not truncate the old database, rename it over another database, change global/Mainnet roles, drop a volume or copy old migration-source data. Verify the new connection's actual database, role, server identity and privileges privately before schema work.

Apply the selected source's schema/migrations explicitly to the new database. `scripts/migrate-postgres.mjs` can migrate whichever database its loader resolves, so use a clean isolated working environment with only the intended fresh secret reference; it also reads `.env.local` and `*_FILE` inputs. Prove no inherited direct `DATABASE_URL` overrides the new file. The normal app additionally requires production `DATABASE_URL` and API token. Do not use `FUNDED_STORE_PATH` to select the new reward file: `server/index.mjs:105–108` interprets it as FILE application storage and rejects it in production.

Create a new generation-specific writable data volume/directory and explicitly set `AUTOMATIC_REWARD_STORE_PATH` to its new `automatic-rewards.json` path; apply it consistently to every consumer/writer. Initialize and durably publish a fresh version-2 reward ledger with the repository's actual empty containers, then validate it through the selected implementation. No old `.lock`, original, schedule, program, proof/control brand or shutdown latch is copied into the new active path. Preserve them in the old archive instead. A process-local latch disappears because the old process is retired, not because its source variable or old ledger was forcibly cleared.

Minimum seeding is **empty schema + fresh reward ledger + explicitly reviewed configuration**, not historical financial rows. Retain only independently verified operator-set `protocolFeePolicy`, `serviceFees` and `appLimits` if required; authenticate their current values and network scope. Do not retain `agencyBudgets`: despite the historical reset SQL's whitelist, it is derived per-mint progress, not a configurable safety limit. Do not copy old launches, settlements, claims, schedules, approvals, funding receipts, sessions, worker health/progress, source-fence cases, signer reservations or a legacy `app_state` migration payload. Existing primary token/pool/program addresses remain configuration; if a product requires a seeded launch record, construct a minimal new-generation record only after native identity validation, without importing historical entitlement/paid flags.

Rotate the dedicated Devnet admin JWT secret before public ingress: clearing revocation rows while reusing that key can revive revoked, unexpired tokens. Use a new Devnet API token to sever old worker/keeper clients. Preserve the old credentials privately; do not change a shared or Mainnet secret file. Empty `auth_records` invalidates normal opaque wallet/X sessions, but it does not replace JWT key rotation.

Give sidecar/worker state and caches explicit generation ownership. Keep Redis infrastructure; do not run `FLUSHALL` or erase a shared cache. Use a supported Devnet-only namespace if needed, or document retained immutable chain-read cache semantics. Do not carry old bound QA control manifests/database hashes into the new generation or reset their closed cases to active.

### 4. Start the new app privately with financial work still contained

Start the new gateway/provider boundary first without financial caller ingress, then the fresh app on its reserved address with `FUNDED_API_ONLY=true`, `FUNDED_COMMUNITY_DROP_AUTO_CLOSE=false`, `FUNDED_OUTFLOW_ALERTS_ENABLED=false` and reviewed per-worker flags. Keep mutating routes, signer loading/custody and external financial sidecars contained during structural validation. **API-only is not read-only**: its signed routes remain registered, so that flag alone is insufficient.

Verify the resolved configuration of **every** app/worker/monitor/signer consumer points to the new generation, with no old DB/FILE/control paths. Keep unchanged Devnet cluster/genesis/program/hash/account/fee limits. Do not assume `FUNDED_SKIP_LOCAL_ENV=true` will load `*_FILE` secrets: the Devnet loader returns early under that flag; qualify the actual startup loader/entrypoint and inspect only sanitized identities.

Confirm schema, durable ledger publication, explicit IPAM, provider identity, frontend/source identity, auth/admin bootstrap and ordinary nonfinancial reads. No old records or legacy actor queues may reappear unexpectedly. Only after the new app is privately verified should root switch the Devnet tunnel/upstream from the recovery hold. Tunnel recreation/routing must use its actual current per-service configuration. Retain the hold service and a tested routing-back configuration until acceptance completes.

### 5. Admit fresh-generation financial flows deliberately

An empty DB/FILE does **not** reset on-chain accounts. The buyback dashboard explicitly discovers unindexed on-chain policies, and the manual on-chain buyback path accepts an unregistered source. Separately, the community index iterates persisted `ledgerState.communityDrops`; it does not discover unknown drops from chain. Reintroducing old drop records can reactivate default automatic closure unless `FUNDED_COMMUNITY_DROP_AUTO_CLOSE=false` (`background-maintenance.mjs:47–61`). No generic application-wide testing-generation filter was found. Therefore broad old-authority scanners/workers cannot be enabled simply because storage is new.

Before enabling each financial role, root identifies its mint/source selection and existing-on-chain-account behavior and proves it cannot unintentionally rehydrate, close, pay or replace legacy testing originals. Prefer genuinely fresh testing mints/source IDs/cycles and explicit supported selection controls. Where the maintained code has no adequate generation selection, keep that role unavailable until separately reviewed isolation/implementation is ready. Do not invent an environment flag that pretends to provide isolation.

Bring up signer and worker roles one at a time against the verified new generation; verify their safe role/build projection and health after each step. Maintain the existing financial limits/custody and closed-case policy. Run genuine Devnet functional/negative/recovery acceptance under the existing bounded test approvals. A blocked paired flow or unavailable native history remains an open acceptance item. This deployment plan grants no extra spend cap, substitute approval, program upgrade or Mainnet release.

### 6. Accept or return to the hold

Accept the structural reset only when the packet contains retirement evidence, preserved archives, successful restore rehearsal, exact fresh DB/FILE identities, all six reservation proofs, source/frontend/image/service checks and unchanged Mainnet before/after proof. Record financial-flow acceptance separately and accurately.

On a failed structural or financial check, re-establish the Devnet hold first, seal/drain the **new** lifecycle when applicable, and preserve its newly created originals and generation data. Roll back only to a pre-reviewed compatible new-generation code/configuration or the standalone hold. Do not restart the retired legacy generation or point an older automatic worker at its archived DB/FILE. Database state is not automatically rolled back by an image rollback; never merge the new test generation into Mainnet or the old archive.

## Tool compatibility and stop conditions

### Source implementation note — restrictive preview

Implement `FUNDED_DEVNET_RESET_PREVIEW=true` only with both server/browser clusters literally `devnet` and `FUNDED_API_ONLY=true`. Validate this before local/secret-file loading and again afterward; refuse signing/custody configuration. The listener must reject every non-GET/HEAD request before app/auth/body callbacks, refuse Upgrade/CONNECT, and avoid installing the RPC WebSocket/live feed. Deny known GET authentication/mobile-wallet/admin/financial action surfaces; keep ordinary public reads. Do not start financial or email workers in this preview. Status/readiness/launch-config must explicitly report `resetPreview:true`, `ready:false` and `financialAdmission:false` without invoking custody getters or inventing worker health. Prove the actual HTTP/listener boundary and startup refusal with isolated tests; deployment, fresh data, and live financial acceptance remain separate root-owned work.

| Tool | Relevant constraint |
| --- | --- |
| `activate-remote.py` | Requires historical `/opt/funded-vip-devnet/.../compose.json` provenance, copies only one old app configuration, does not invoke IP preservation, and may restart workers. The current safety addendum explicitly rejects it for today's layout. |
| `funded-release.mjs prepare` | Freezes read-only binds, externalizes existing named volumes/networks and requires a reviewed Devnet frontend bind. It does not create a fresh database/volume or preserve the six IPs automatically. |
| `funded-release.mjs deploy/verify` | Assumes an existing enumerated release-service set and normal public frontend/launch readiness; gateway/tunnel are not in its normal release up list. Paused legacy services, separate service images/configs and hold-mode HTTP need a separately qualified orchestration packet. |
| `replace-pending` | Runtime-equivalence checks intentionally reject changing DB secrets, volume/generation bindings and other financial configuration. A fresh generation cannot be disguised as a source-only pending replacement. |
| `reset-devnet-app-data.sql` | Destructively truncates a hardcoded legacy database or tightly named rehearsal database under an exact table inventory. It is not the proposed fresh-generation mechanism. |
| `reset-devnet-reward-ledger.mjs` | Refuses nonempty obligations and unknown current schema fields; it cannot clear the recorded 7,761 schedules. Preserve that ledger and create a new one instead. |
| `build-remote.sh` | App build refuses an existing source directory; gateway build removes its selected staging directory. Use unique checked staging paths, exact revision/archive and private logs. Build success is not deployment acceptance. |

Stop and retain/recover the hold if any Mainnet identity/binding changes; a target is not uniquely Devnet; the Engine cannot qualify paused termination; archive/restore or capacity checks fail; a new DB/role/FILE/control path resolves to legacy/shared storage; a fixed IP is missing/conflicting; service-specific settings drift; signer/provider/program identity differs; an old obligation is unexpectedly rediscovered; a new durability/drain remains unconfirmed; or a proposed rollback would revive legacy actors. Record the actual cause and current containment without weakening a gate to make acceptance pass.
