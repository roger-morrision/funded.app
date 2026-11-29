The restore preflight checks all three closed journal copies against a separately retained latest manifest digest and the explicitly reviewed release context:

```text
node scripts/check-conversion-restore-witness.mjs RESTORED_DIRECTORY MANIFEST EXPECTED_RETAINED_SHA256 REVIEWED_CONTEXT_JSON
```

The directory contains `controller.json`, `operator.json` and `price-attestation.json`. The manifest uses the existing schema-1 restore format: `reviewedContext` and `journalSha256` for those three roles. The context file supplies `programId`, `programDataSha256`, `policyHash` and `genesisHash`. No secrets belong in the context file. Output contains only hashes and the scope of verification. The command never prepares a runtime, loads custody, signs, sends, creates files or repairs a failed copy.

Stop and drain all cooperating controller and signer writers before capturing or checking a set. This command does not establish quiescence or lock live files. A mismatch is a restore failure; it does not authorize deleting an attempt, selecting fresh provisioning or retrying a financial transaction. Keep the original files for investigation.

The expected digest must come from the latest retained checkpoint, rather than being calculated from the restored manifest at startup. Restoring all three old journals together with their old manifest is internally coherent. It can only be detected here if the caller supplies the newer retained digest. This utility does not establish that the supplied digest is latest, create a durable checkpoint, or survive loss of every copy on the accepted single Docker host.

After a byte match, normal recovery-only runtime admission must still validate each journal's signatures, context and cross-role consistency, then reconcile original signed attempts against authenticated finalized chain evidence. Fresh signing after restore remains disabled until the operational no-loss/chain-reconciliation release criterion passes. These local checks do not constitute production restore acceptance.
