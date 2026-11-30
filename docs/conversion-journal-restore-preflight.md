The restore preflight checks all three closed journal copies against a separately retained latest manifest digest and the explicitly reviewed release context:

```text
node scripts/check-conversion-restore-witness.mjs RESTORED_DIRECTORY MANIFEST EXPECTED_RETAINED_SHA256 REVIEWED_CONTEXT_JSON
```

The directory contains `controller.json`, `operator.json` and `price-attestation.json`. The manifest uses the existing schema-1 restore format: `reviewedContext` and `journalSha256` for those three roles. The context file supplies `programId`, `programDataSha256`, `policyHash` and `genesisHash`. No secrets belong in the context file. Output contains only hashes and the scope of verification. The command never prepares a runtime, loads custody, signs, sends, creates files or repairs a failed copy.

Stop and drain all cooperating controller and signer writers before capturing or checking a set. This command does not establish quiescence or lock live files. A mismatch is a restore failure; it does not authorize deleting an attempt, selecting fresh provisioning or retrying a financial transaction. Keep the original files for investigation.

The expected digest must come from the latest retained checkpoint, rather than being calculated from the restored manifest at startup. Restoring all three old journals together with their old manifest is internally coherent. It can only be detected here if the caller supplies the newer retained digest. This utility does not establish that the supplied digest is latest, create a durable checkpoint, or survive loss of every copy on the accepted single Docker host.

After a byte match, normal recovery-only runtime admission must still validate each journal's signatures, context and cross-role consistency, then reconcile original signed attempts against authenticated finalized chain evidence. Fresh signing after restore remains disabled until the operational no-loss/chain-reconciliation release criterion passes. These local checks do not constitute production restore acceptance.

The private production `recover` launcher now requires the retained witness before preparing its runtime:

```text
FUNDED_BUILD_ID=REVIEWED_REVISION node scripts/run-production-conversion-service.mjs recover DEPLOYMENT_JSON BINDINGS_JSON MANIFEST EXPECTED_RETAINED_SHA256
```

It validates the disabled-signing controller configuration, derives the reviewed context from that configuration, and checks the three exact journal files named by its bindings before loading RPC/authentication references or preparing a runtime. It does not accept an alternative restored directory or a separate caller-supplied context. Keep all writers quiescent through preparation: the preflight reads are not an atomic snapshot or a live-file lock. The digest still must come from the latest retained checkpoint outside the restored set. An old set with its old digest remains indistinguishable if the caller loses that newer checkpoint. This launch-time guard does not establish checkpoint freshness, create backups, grant signing, or replace finalized reconciliation. `check` and `serve` retain their existing scope and do not claim restore verification.

The maintained `node scripts/check-token-conversion-restore.mjs` rehearsal now invokes this byte preflight in its fresh child process **before** preparing the recovery-only runtime. Its parent retains the expected manifest digest separately from the copied files. It exercises actual synthetic signed and verified journal records, each older role copy, corrupt/wrong-context copies, an entire older set with its own matching older manifest, and a missing retained digest. The older manifest and all three older files can match each other while still being refused against the newer retained digest. This is a test-harness composition; it does not provision a production witness, establish the latest external digest, or add automatic restore/signing admission to a service.
