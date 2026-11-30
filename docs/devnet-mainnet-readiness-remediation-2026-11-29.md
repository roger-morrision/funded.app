# Devnet remediation and mainnet readiness — 2026-11-29

**Mainnet remains NO-GO. No Mainnet deployment or transaction was performed.** This report separates scoped, confirmed Devnet evidence from the remaining release acceptance gates. It is not a full application acceptance certificate.

## Owner decisions applied

- Guardian review minimum: **1 hour**. The application retains its existing 15-minute scheduling margin.
- Verify mandatory new account fields in a **separate Devnet deployment**; do not upgrade or migrate existing shared launches.
- Retain the isolated program under dedicated QA authority **7epA9KQ5wkwo5wZ5kcY8CfVUvpwVJoAMz2RNqt2ZwK5Y**. No newly generated private key was saved.

## Remediation source and local verification

The isolated branch `codex/devnet-readiness-20261129` contains source commit **2ed2cf13259878456a2e61def5be80ef8a3eea55**, based on **5b50a9cf536bbc02fadb633fd0d802a01109c0a0**. It deliberately does not certify concurrent, later application or contract changes in the shared checkout.

Changes include the one-hour review policy; honest partial/failed acceptance reporting; lossless RPC/cache transport for unsigned 64-bit JSON values; browser-safe, independently checked Anchor discriminators; and explicit construction of the native Pump collection instruction. The previous SDK-array selection could create only an ATA and collect no fees. The regression was first detected on Devnet by checking the absent credit, then fixed and exercised against a second fresh coin without a pre-existing router ATA.

Fresh frozen-lock dependencies with Node **24.22.3** passed:

| Check | Result | Scope |
| --- | --- | --- |
| Security | 146 passed; 131 required; zero failed/skipped | Local tests |
| Production integration | 174 passed; 173 required; zero failed/skipped | Mocked chain/finality; not live acceptance |
| Focused regressions | 35 passed | Overlaps the suites above; do not add counts |
| JavaScript syntax | 1,338 files passed | Source checks |
| Structure | 1,616 code files passed | Repository checks |
| Frontend production build | Passed | No `node:crypto` browser dependency failure |

The final verification image is `sha256:0be66979bcec245476aec0c7186cae4a92330214dd1011d9bc5b0470d16843fe`. Tests ran without network access. Test logs and build logs are in the public evidence directory listed below.

## Confirmed isolated Devnet evidence

| Item | Value |
| --- | --- |
| Program | `bSrQc9ffvZeLBTEq4rCe7KwRYL8DqjaV2TyKRMGxPZK` |
| ProgramData | `D9n2FnGQNoUK6Fj2esuWVXZRnws7wZDxW7NyBkmAXJka` |
| ELF bytes / SHA-256 | 1,234,024 / `8196508d82a0d9044f0a674340ed324d14383d9882c44cb606843b8e4027d6d1` |
| Current ProgramData SHA-256 after authority handoff | `d89e10e7359b7f486ddf600ba45098b983a96497d15d06cee957f9dd00cc2285` |
| Retained QA launch lookup table | `EXLNACKPrKYYAdsFq4B6R4kJm7bdkboCf7xZDDVYrtPCy` |
| Independent read-only recheck | 2026-11-29T15:04:37Z; finalized slot 527625767 |

The fresh read-only process checked **20 finalized financial transactions**, two launches and **seven exact payout credits**. Each launch atomically reserved 30,000,000 tokens (30,000,000,000,000 base units). Fresh buy/sell token and fee deltas were checked. Collections and settlements reconciled as follows:

| Fresh mint | Collected lamports | Allocated lamports | Retained rounding dust |
| --- | ---: | ---: | ---: |
| `FVBiq2KnWSR6bvi645NT8AiWQkjuQHta8tTomeGpquw8` | 253,598 | 253,592 | 6 |
| `JATw2bSXVujWCZV5w4uXRPHZ5njxbjELw6MpkaRmvSxq` | 390,145 | 390,141 | 4 |

The second launch verified creator, operations and three referral-level credits, explicit creator consent, rejection of a tampered recipient, and replay rejection. A real scheduler published and executed a two-recipient SOL Merkle cycle from 117,043 lamports of holder allocation; finalized recipient credits matched and repeated execution submitted zero transactions. This used legacy receipts and deterministic recipients: it does **not** establish full holder-history, bitmap, or daily-rank eligibility acceptance.

The handoff checked 25 program-owned accounts. Financial policy/receipt account bytes and balances were preserved; only the allowed authority/configuration records changed. Eight ephemeral recipient/creator wallets and the temporary controller were emptied. **6.378069432 Devnet SOL** of unused funding was returned to the existing QA funders; **6.269720760 Devnet SOL** of program rent was deliberately retained. The temporary lookup table was deactivated and closed after its cooldown. The memory-only controller exited, destroying the generated keys. The existing shared Devnet program was not upgraded.

These launches are direct contract fixtures; they were not registered in the public application directory. Do not infer full application or worker acceptance from these receipts.

## Live runtime remediation

The RPC gateway now preserves the exact JSON integer token `18446744073709551615` rather than rounding it into a floating-point representation rejected by the native Solana CLI. Its exact image passed three regression tests, a live finalized Devnet account read, matching direct/gateway integer tokens and an actual native CLI read.

Gateway image: `sha256:e7ab2b0d0644b729f5f2672e3734448aada82f3e5b808372663338002d6da723`. Its prior image was archived with SHA-256 `97743a0d40e442547f66e0e0ce685a2d40b3d639a6ac454392d47d8f76b4e3e7`. Environment, ports and secret mounts were preserved; financial services were not recreated.

The collection helper patch was deployed and checked at **2026-11-29T15:36:29Z** as an exact one-module overlay, image `sha256:9072b7d47fec6143992d23a7a82f7f2c491042745d3fb9b89148b498199019b8`. All three exact-image regression tests passed. The live file matched SHA-256 `68d8e7dd20552ff2fb2142849ffdf3459ef6eeb688d2bba0b8def9713726d502`; Devnet cluster, frontend build, 2 GiB memory limit, environment and mounts were preserved, with zero replacement restarts. The previous app image archive has SHA-256 `d8665f82416b3d682f803e60e63dff686ec9c7651bf9f8b4a1ee7a354a98bc66`. Its graceful shutdown stalled and required an explicit kill before the tested replacement started. The exact-image tests, source hash and API smoke do not establish full application financial acceptance. See `collector-runtime.json` for the runtime record.

## Production ELF evidence and candidate drift

[CI run 46268897128](https://github.com/roger-morrision/funded.app/actions/runs/46268897128) succeeded for source `5b50a9cf536bbc02fadb633fd0d802a01109c0a0`. It executed 11 exact-production-ELF financial tests in local LiteSVM against freshly captured, read-only mainnet account data. The production ELF was 1,139,744 bytes, SHA-256 `322ed873995d3b4bc7609300a43d5cc465de8ff4c32b476bdae336d64bf0f647`. Those tests cover buyback, conversion categories 5/6/7 and an agency milestone. They are **local-only**, not Mainnet transaction execution.

Subsequent parallel contract work changed native credit/dust accounting. The newer producer source is `158d9443d7b3b11395ed3fe45cfca1f1f572e069`, with production ELF 1,142,736 bytes, SHA-256 `bdc4ada6f96228fb50ca59a8d3146394c0d7f433680ee5d14a8c0e1111c18a53`. Its first retained producer run `46273527160` failed stale identity/exact-production pin gates. This was superseded by successful clean [CI run 46275538612](https://github.com/roger-morrision/funded.app/actions/runs/46275538612), source `8254e134a65945800ba8346917cf6a9ae5c0fb4d`: pinned production reproduction and **17 exact-production-ELF financial cases** passed (four buyback, four conversion cases for each of categories 5/6/7, and one agency milestone). Ten configurable-Devnet administration/stale-order cases also passed. This clears the newer candidate's clean reproduction and local exact-ELF replay gates. It remains `deployEligible:false`, awaiting independent review and the remaining live release gates. The retained isolated live Devnet program still contains the earlier contract source; it does not certify live execution of the newer accounting binary.

## Remaining gates and user involvement

1. **Review the final contract candidate independently.** Clean pinned reproduction and exact-production financial replay passed for the newer candidate as recorded above. Any subsequent contract change invalidates that coverage until reproduced and replayed. The selected Claude Desktop second-review route remains applicable; this report adds no new reviewer policy.
2. **Consolidate the final application, workers and signer release.** Concurrent hotfixes currently have separate images/configuration. Restore the accepted rollback image or establish a replacement baseline only after full acceptance. The previously accepted image `cb837e28cfe942451cf25c0f1520d85b9c5b2d789191320b0549d11be2005bbb` was unavailable locally; a gateway/app hotfix archive does not repair that release-wide gate.
3. **Run the remaining fresh Devnet application journeys against the final contract candidate:** public registration; paid promotion and burn/cancellation recovery; migration followed by buyback/community claims; developer escrow/unlock; real X identity; admin wallet signature plus email OTP; holder-history/rank cutoffs; and worker restart/durable recovery, including shutdown/drain behavior. The scoped contract/scheduler fixtures above do not cover them.
4. **User participation:** real X authorization and admin email OTP require the account owner. The three requested policy/deployment-retention choices are resolved. No Mainnet deployment approval is requested.

The one-hour guardian decision in this report supersedes the older candidate packet's stale statement that this choice is unresolved. Historical account migration is not solved by choosing a separate Devnet deployment; any later upgrade of existing state still needs its own verified migration plan.

## Evidence locations and reproduction

Public, key-free evidence is under `C:/Data/DevApps/funded.app/data/qa-evidence/devnet-mainnet-readiness-20261129/`: `public-devnet.json`, `public-recheck.json`, `isolated-devnet.so`, `contract-ci.log`, `node24-checks/`, `build-checks/`, runtime reports and `manifest.json`. The manifest hashes the archived files. It does not constitute independent approval.

The read-only replay script imports repository modules. Copy `verify-public.mjs` to the root of the isolated checkout (or a matching `/app` test image), provide `public-devnet.json` as its first argument, optionally set `FUNDED_READONLY_DEVNET_RPC_URL` to a Devnet endpoint, and run it with Node 24. It loads no signer and refuses a non-Devnet genesis. Do not run it from the archive directory without resolving its repository-relative imports.

CCE indexing completed after the substantial source changes (1,997 chunks / 497 files; 96% cache hits). `cce savings` was checked; its estimate compares indexed-codebase reading and is not a measurement of model billing or test coverage.
