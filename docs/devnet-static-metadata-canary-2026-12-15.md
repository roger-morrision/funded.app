# Persistent metadata for the Devnet canary

The selected launch intake must fetch the exact public `https://funded.vip/m/<mint>` JSON and its signed image before reserving the ticker. Its isolated database is separate from the existing public preview. Private database reads cannot establish public delivery.

The new local tool verifies an existing wallet- or mint-signed Devnet metadata payload, exports only public metadata/artwork, and serves a pinned immutable archive without database credentials or signing authority. It creates no identity, approval, transaction or provider publication.

## Local preparation

Use the actual reviewed signed metadata payload for the original mint. Keep that input private; never copy it to the public archive or upload it as the metadata JSON. No key material belongs in either input or archive.

```text
node scripts/funded-vip-devnet/metadata-static-cli.mjs export --signed-json <private-original-json> --directory <new-public-packet-directory>
```

Retain the emitted `mint`, public file hashes and `manifestSha256` in the release evidence. The tool accepts explicit signed artwork only, fixes the origin to `https://funded.vip`, and rejects changed existing bytes. It syncs the complete packet in a separate staging directory before atomically publishing the whole directory. An interrupted staged export can be retried from the identical original; a manually corrupted final directory remains refused. The reader also requires the manifest's separately retained checksum. Public archive directories are 0755 and files 0644 for an unprivileged read-only server; parent directories must permit traversal.

```text
node scripts/funded-vip-devnet/metadata-static-cli.mjs serve --directory <public-packet-directory> --manifest-sha256 <retained-checksum> --host 127.0.0.1 --port 8080
```

The default bind is loopback. `0.0.0.0` is an explicit option for a reviewed private container network; it does not configure ingress or authorize publishing a port. The listener returns only GET/HEAD for its exact mint's metadata, image and optional banner. Other mints, API paths, queries and write methods are refused. Request bodies, signatures and credentials are never logged or served.

## Proposed live publication boundary — not executed

1. Preserve the observed remote-managed Cloudflare mapping. A read-only sanitized log projection at 19:54 Bangkok on15December found configversion7, logged14December03:45:09UTC: `funded.vip` and `www.funded.vip` have no path restriction and use `http://app:8787`; the final fallback is `http_status:403`. No token/configfile was read and no raw log was emitted. A separate read at19:56 confirmed both containers share `funded_vip_devnet_database`, the current app has alias `app`, and direct/public root pages return200. The public page is markedDYNAMIC but its HTML hash differs from the direct page, so exact forwarding-byte parity is not claimed. Evidence: `tmp/devnet-c5-ingress-log-readonly.json` and `tmp/devnet-c5-origin-readonly.json`. Sharing a network namespace is unnecessary for this DNS service mapping. Any new exact metadata-path rule needs a concrete reviewed Cloudflare/operator change while retaining these existing routes; do not change the unrelated Mainnet Caddy service.
2. Bind the review to one actual creator, original mint, metadata manifest checksum, newly qualified code/image, release/policy/generation pins, finite session window and aggregate budget. The existing eight disabled switches do not implement an automatic creator/mint/window/budget allowlist.
3. Store the public packet in a new persistent root-owned directory separate from all financial stores and the candidate database; for example `/opt/funded-vip-devnet-public-metadata/<mint>`. Mount it read-only in a service with no signer files, database URL, component token, provider credential or financial worker. Back up the packet and checksum first.
4. Use a newly built and verified image containing the tool. The qualified `18fb2411` image predates these new files; its byte-parity evidence cannot qualify an overlaid or changed image. Do not overlay new code onto it and retain its old provenance claim.
5. After the concrete network/origin is reviewed, route only the exact `/m/<mint>`, `/devnet-images/<mint>` and optional `/devnet-banners/<mint>` GET/HEAD paths. Preserve other preview traffic, all old public metadata and the quarantined financial services. No wildcard API route or candidate-wide activation is needed for metadata.
6. Verify from both an external client and the candidate that the actual public responses match the exact JSON, MIME types and artwork SHA-256 values without redirects or credentials. Obtain the genuine intake's verified 201 before approving any paid launch transaction.
7. After a successful **or uncertain** mint submission, keep those public files and routes available independently of canary shutdown. Verify the same URLs after a static-service restart, restored archive and financial rollback. Removing the service or making its metadata return 404 is not a valid rollback for a possibly created token.

No host directory, network, DNS, tunnel route, database, key mount or financial service has been changed by this tool work. Actual publication, owner/operator approval, host signer qualification, liability/budget reconciliation, live launch and on-chain recovery remain separate gates.

## Engineering verification

The final eight new packet/CLI tests and seven existing publication tests passed together (15/15) after independent review reproduced and corrected interrupted-write recovery, mutable response-buffer and parent-directory sync retry bugs. A separate network-isolated Linux run passed all eight portable cases and two POSIX cases (10/10) as UID1000 on a read-only root, with owned-container cleanup confirmed. Evidence is retained at tmp/fd-c5-metadata-87a4e52d-eda0-42e8-8416-9bea82fd3210/report.json. Cases cover real Ed25519 QA payload validation, byte-exact public verification through the existing publication checker, interrupted data/manifest writes, orphan staging/reload, immutable replacement refusal, copied handle/network/signature rejection, hard-link/junction rejection, exact-route GET/HEAD behavior, response mutation and independent archive restoration. The synthetic QA signatures are not live owner acceptance.
