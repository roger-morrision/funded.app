# Retired token and transaction display cleanup

The owner requested removal of old Funded product tokens and transactions, then asked to fix all remaining issues. Read-only live inspection found no old product-scope markers in any public table in active Devnet, active Mainnet or the retired Devnet database. All 62 registered retired-generation launches use the current product scope. The historical thirteen-mint old-product manifest is unavailable; the existing 84-address permanent Devnet exclusion inventory is broader and must retain its actual meaning.

Fix demonstrated paths that can rediscover permanently deleted Devnet mints: token cache writes/reads/listing, direct token market/history and discovery routes, registry queries and display projections. Use the existing exclusion inventory, scoped to Devnet. First-party launch discovery/featured records must use current V3 scope. Standalone paid listings and paired registries remain supported. Unknown external market tokens must not be deleted by age, name, schema version or provider API version.

Preserve current V3 records, legitimate Mainnet/external tokens, immutable original receipts and private archives. No signing, sending, burning, policy-limit changes, deletion of private custody journals or activation of financial roles. Source correction and local merge are authorized; deployment and genuine financial acceptance remain separate requirements.

Reuse existing tests and fixtures. Add only meaningful behavior coverage for the reproduced leak and network isolation. Maintain the explicit unit/integration/browser/source partition and full CI gate. Record exact changes, checks, live observation limits and outstanding external inputs in one current status document.
