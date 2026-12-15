# Devnet preview deployment — 2026-12-15

The application changes through `e30643ddd3407310d52babdeaf16fbfaeed04d18` are deployed to https://funded.vip as a read-only Devnet preview. Docker health is healthy. Public health returns HTTP 200 with that exact build. Financial readiness remains false; readiness, sign-in, and admin nonce routes return the expected HTTP 503 preview response.

GitHub `main` includes the application changes and `fe9df802cc7c38cca90b7c697e3e6b95af2bcefc`, which corrects the pinned SBF compiler version-report check. The latter changes two build/verification scripts and evidence, not runtime application code. Subsequent deployment-evidence commits do not change the deployed application revision.

## Verification

- Built image `sha256:e40e859600f4ed49e6edde755e1e4cdf178064ed0d7eaada08f5832fd9dd06ef` from 3,223 verified raw Git files at `e30643dd`, with the pinned Node base and literal Devnet/read-only browser settings.
- All 39 preview/admission tests passed inside that exact image without network access or custody mounts. Restored the database and app-data backup into an isolated clone, then successfully rehearsed old app → new app → old app, including startup schema compatibility.
- Replaced only the Devnet app. Verified the original secrets, reward-ledger bytes, mounted volume, six fixed private addresses, all other Devnet container bindings, and all seven Mainnet container bindings remained unchanged.
- Final active database counts: zero launches, collections, settlements, generation records, paired claims, custody reservations, and reservation aliases; two existing state entities. Startup added three empty journal/reservation tables, as rehearsed on the clone.
- In the public browser, Home, Explore, and Portfolio rendered at 1440px desktop and 390px mobile widths without horizontal overflow. The Devnet/read-only labels were visible. Five metadata/artwork/logo URLs for a permanently retired mint returned 404. No RPC resource requests were observed during these browsing checks.

The first switch was rejected because existing explicit Compose revision labels overrode the new image metadata. Automatic rollback restored the old app. A separate comparison rejected Compose's generated environment-file label; reconciliation then certified the restored app against the original baseline, including health, preview responses, secrets, and protected containers. The reviewed continuation corrected the three revision/digest labels, asserted the exact generated metadata, and bound the next attempt to the restored app's exact ID and snapshot hash. Original attempt records and the original baseline were retained. The continuation completed successfully.

## Evidence and limits

[Deployment evidence](evidence/devnet-preview-deploy-e306-2026-12-15.json) records the image, source/backup hashes, admission hash, activation, and final checks. [Public browser evidence](evidence/devnet-preview-public-e306-2026-12-15.json) records public responses and browsing observations. Private snapshots, backups, resolved configuration, and rollback plans remain in the protected remote deployment packet; no credentials are committed.

This deployment verifies browsing and preview boundaries. Expected 503 responses remain for unavailable financial/price/reward services. No wallet signing or financial acceptance was performed. Mainnet was not deployed or activated: approved release/custody/budget inputs and genuine funded cohort/settlement acceptance remain outstanding.
