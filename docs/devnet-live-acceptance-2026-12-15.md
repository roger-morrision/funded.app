# Devnet runtime qualification

The [running instructions and live checklist](../config/devnet-live-acceptance-2026-12-15.json) separate a disposable engineering run from live financial approval. The [recorded checks](evidence/devnet-local-qualification-2026-12-15.json) cover actual server startup, storage admission, local role identity matching and public Devnet reads. The public preview remains a separate deployment.

## Private host candidate

Run `node scripts/devnet-qualification/host-candidate.mjs --preflight` on the prepared workstation. The [offline preflight](evidence/devnet-host-preflight-2026-12-15.json) checks the pinned generation inventory, finalized baseline at slot 533279284, public identities and prior source hashes. The proposed generation digest is `a3f1abe6271582241696f1f6777d97d66caad18d295e951d8e90da874059a4bc`. Its four role names and database are unused in the observed cluster. The generation blocks 62 legacy launch mints plus four QA identities, with three overlaps. One prior QA archive barrier is pending. Including it in quarantine does not mark the case closed.

The [unsigned Standard launch simulation](evidence/devnet-standard-native-simulation-2026-12-15.json) at slot 533279743 consumed 274,935 compute units. Its 1,199-byte message and transaction envelope had two zero signatures. The simulated creator debit was 36,147,368 lamports against a balance of 564,803,252. No payment, launch, quote issuance or authorization followed from this simulation.

Use the exact Git commit proposed for release to generate the inventory for review. The command reads the raw Git blobs, preserving the original line endings and content. It fails if the revision predates a required entry point. Use the reviewed inventory’s `sourceSha256` as the third argument to the render command.

```sh
node scripts/devnet-qualification/host-candidate.mjs --review-source <40-character-source-revision>
node scripts/devnet-qualification/host-candidate.mjs --render <40-character-source-revision> sha256:<64-character-local-image-id> <reviewed-runtime-source-sha256>
```

Rendering requires local Docker and Python 3. It checks the image ID, OCI revision and inherited settings. A stopped container supplies the image’s actual files through a streamed tar archive. The checker hashes each runtime source path and raw bytes without running the image. Missing, changed, duplicate and extra files in the runtime inventory fail the check. The browser settings must report the approved Devnet public identity and match the source digest calculated in Linux path order. This check covers build provenance. It does not reproduce the generated browser assets. The reviewed source digest enters all four environment pins.

The renderer writes a new ignored directory under `.secrets/devnet-candidate-20261215/`, refuses an existing bundle, and never runs the generated SQL or starts Compose. Treat the entire directory as private. The package contains the verified source manifest, fresh database credentials, API and peer tokens, four effective environment files, pinned public policies, SQL and Compose. No role key is embedded. Preserve this exact package for any restart because regenerating credentials changes the release digest.

The deployment boundary is as follows.

1. Verify the same Devnet PostgreSQL cluster identity, unused database and roles, unused reward volume and intact legacy recovery hold immediately before provisioning. The generated SQL refuses a different cluster or any occupied role or database. It creates a new schema-free database and three login roles. The existing operator creates the fourth, non-login owner. The operator alone uses the privileged provisioner. An interrupted bootstrap requires inspection of the existing namespace.
2. Install the reviewed package separately from the preview. Linux ownership must be root with mode 0700 on private directories, 0400 on private files and 0444 on public policy files. The four future root-owned files in `role-files/` are `authority-key`, `keeper-key`, `referral-key` and `price-key`. The retired host files are owned by UID 1000. Leave them intact. Compare the intended isolated files against the checked public identities before enabling a service.
3. Before invoking the operator, run the mount check inside each of the four exact service images. For example, from the private bundle use `docker compose -f compose.json --profile canary run --rm --no-deps app --env-file=/run/devnet-private/component.env scripts/devnet-qualification/host-mount-check.mjs app`. Repeat for `primary` and `price`, then for `operator` under profile `provision`. This command checks user, file ownership, read access, mount permissions and effective digest without opening signer files. The local permission rehearsal used temporary non-key files. It passed all four components and rejected UID 1000. An isolated PostgreSQL 17 rehearsal separately rejected the wrong cluster, duplicate namespace and three invalid passwords, and accepted all three generated SCRAM logins.
4. The operator profile uses the existing `provision` entry point. Inspect the acknowledged generation, SQL release and FILE marker before starting the private canary profile. The app, primary and PRICE containers publish no host ports. The app and primary share a wallet identity endpoint on the primary. Only the primary and operator can write the new reward volume. No preview, tunnel, recovery hold or Mainnet service belongs to this Compose project.

The reviewed image and dedicated role mounts are outstanding. The package does not perform provisioning, switch traffic, approve a release, sign a transaction or clear prior liabilities.

## Run the candidate

Use Node 24 with this project's dependencies, Git, a local Docker Linux engine and the locally installed `funded-node24-dev:latest` and `postgres:17-alpine` images. The Node image must contain the project's Linux dependencies in `/app/node_modules`. The script resolves image IDs before execution. The host needs read access to the public Solana Devnet RPC endpoint.

```sh
node --test tests/devnet-local-qualification.test.mjs tests/devnet-generation-http.test.mjs
node scripts/devnet-qualification/run.mjs
```

The default command uses disposable public roles and a constrained PRICE policy. Its only external requests are finalized, read-only Devnet RPC calls. Every service runs in a separate Linux container with Docker networking disabled. A loopback reader replays the captured block and account bytes. The reader refuses any send, simulation, unsupported method, older account context or unknown account. The run creates a new database cluster, fresh credentials and fresh volumes. It removes those resources after success or failure and returns a nonzero exit code on an incomplete check or cleanup.

The following workstation command also verifies the locally prepared role references and the corrected, inactive PRICE policy.

```sh
node scripts/devnet-qualification/run.mjs --check-local-roles
```

This optional mode requires the private workstation inventory prepared on 15 December. A short-lived local process reads the four named credential files, validates each complete key pair and returns only match flags and hashes of public addresses. Authority and PRICE match finalized native accounts. Keeper and referral are checked against the project’s Devnet public role inventory. Treasury and reserve table references also come from the project. Private signing keys never enter the Docker containers. No transaction is signed. The narrower `--check-local-price-policy` option compares only the inactive public policy and its recorded native signer identity.

## What the command verifies

- The chain capture verifies Devnet genesis, the project’s full ProgramData hash and upgrade authority, the fee router, PRICE signer, 117-byte agency configuration, and Pump global settings. The active reserve lookup table must be mature. Both public launch receipts must match its indexed address prefixes. App and primary metadata use `https://funded.vip`.
- The operator provisions a fresh PostgreSQL 17 cluster through the existing operator entry point. A second invocation must return the same release. The non-login owner, app reader, custody writer and privileged provisioner are distinct. Local application connections require SCRAM authentication over a Unix socket. The operator writes the SQL and reward-file markers. The final check requires one release, ledger version 4 and no sealed financial rows.
- The policy generator hashes the exact staged source bytes, uses the first 40 hexadecimal characters as a local build identifier, and creates distinct pins for the four component environments. Linux mounts the public policies read-only with root ownership and mode 0444. Each component sees only its own credential volume, with files at mode 0400. Fresh URLs, passwords, credentials and live key files are absent from the public evidence.
- The actual `server/index.mjs` process must serve health and launch configuration with the same generation and release. It must refuse an unauthenticated creator recovery with HTTP 401, report disabled new launches, and shut down cleanly. Collection, settlement, community funding and holder reward funding must each reject a missing bearer with HTTP 401 and an authenticated unknown source with HTTP 409. The selected admin wallet list exposes public balances without constructing a legacy signer. A second app process reopens the generation and composes the wallet identity and custody clients.
- The private primary validates the mounted launch service, Standard agency terms and generation-bound Pump curve keeper policy. The launch intake must refuse configuration without its authority key reference. The independent PRICE runtime checks the native account against its own signer and public policy. Worker signing, financial source admission and transport remain disabled.

The app and primary pin the same operations recipient, treasury and wallet identity endpoint. Their configuration digests bind the automatic disbursement, community funding, holder reward funding, operations payout, creator wallet payout, referral payout and trade referral switches separately. Only the host primary references the referral payout key. Neither isolated run mounts signing keys. The [default run](evidence/devnet-disposable-qualification-2026-12-15.json) uses disposable public roles. The [workstation run](evidence/devnet-local-qualification-2026-12-15.json) checks the earlier Devnet operations address. Its program ID matches but the ProgramData hash has changed, so this address still needs review for the current build.

## Prior financial records

The [read-only recovery inventory](evidence/devnet-recovery-inventory-2026-12-15.json) separates three unfinished workflows from legacy worker summaries and already funded rewards. The recovery hold was still running on 15 December.

- Two queued buybacks each retain 2,775 lamports above rent in their own category vaults. Each has a finalized collection and settlement, no prepared or signed transaction in its queue entry and no native buyback receipt.
- Three X funding entries share one 812,818-lamport withdrawal. The current and archived wallet approvals each lack the authority signature. Both actual blockhashes were invalid, both lifetimes had elapsed and neither signature had a visible transaction. The withdrawal account was absent. Preserve both originals and review this batch once.
- The developer release worker reported zero pending releases. All 39 assigned pools belong to paid schedules. The 14 available pools total 2,679,148 lamports across 13 mints. Each related reward vault covered the recorded amount above rent. All 16 decoded reward reserves reported zero outstanding. No deferred or indexing schedule had a recorded payment, payout attempt, pool ID, funding signature or cycle signature. One daily bonus snapshot still requires reconciliation and the community delivery status reported 62 waiting.

At finalized slot 533277337 the authority held 7,709,059,903 lamports and the keeper held 2,456,745,098. Subtracting the 3 SOL authority floor, two maximum legacy buyback rent allowances and one X withdrawal rent leaves 4,591,879,378 lamports before fees. The keeper had 2,456,415,498 above its native rent floor. These figures exclude unquoted future fees and any liabilities outside the inspected records. Do not treat them as spending authority. The latest of the 597 historical account reconciliations was dated 7 December. Preserve the prior generation and quarantine while checking later activity.

## Live deployment is still gated

The public preview observed on 15 December at 13:34 Bangkok time served health and launch configuration with HTTP 200 and readiness with HTTP 503. Its [build](devnet-preview-deploy-2026-12-15.md) was `e30643dd`. The December 14 [storage preparation](evidence/devnet-fresh-generation-preparation-2026-12-14.json) described an empty database and volume. Neither establishes a current live generation.

Two historical local PRICE policies had stale program pins. The inactive replacement preserves the previous limits, public signer identity and market configuration and updates only the reviewed ProgramData hash and upgrade authority. No active settings were changed. This workstation's reference inventory is owner-only. Existing credentials were left in place. An operator must provision the intended root-owned Linux mounts and validate access on the actual deployment.

The public fee sample uses the Standard vault instruction shape with a placeholder mint. A real mint needs its own finalized fee, rent and reservation. The observed balances exclude the effect of outstanding holds. Reconcile the original generation, release history, consumed authority, protected source inventory and pending liabilities before selecting any live storage. The isolated candidate's empty quarantine, fresh baseline, operator credentials and build identifier apply only to its short-lived database.

Live acceptance still needs the independently reviewed release and custody profile, actual owner and admin sessions, and finalized originals and balance proofs for the [remaining flows](devnet-mainnet-flow-matrix-2026-12-14.md). No tests here grant authority to deploy, move funds, rotate roles or overwrite existing ledgers.
