# Analytics availability repair plan

Goal: eliminate repeated cold receipt verification after restarts without weakening financial evidence, then audit public desktop/mobile routes and interactions.

Architecture: preserve the existing exact-input proof cache keys and finalized verifiers. Back the payment caches with the existing derived receipt-proof index; invalid or missing index entries still require fresh RPC verification. Each cache operation uses one entry within the index's page limit. Do not start another financial worker or sign transactions.

1. Add failing regressions for durable cache reuse across reader instances, input/network isolation, malformed cache entries, storage failures and RPC recovery.
2. Implement the bounded finalized-payment proof cache and wire the existing daily, referral, automatic and direct-payment verifiers to it. Keep candidate/entitlement checks and coverage computation.
3. Verify cold reads against current Devnet data using a read-only diagnostic. Inspect partial evidence and reconciliation causes independently; never manufacture financial witnesses.
4. Run focused and full tests, build and review. Deploy only Devnet after checking the running tip.
5. Audit the route inventory, public aliases, dynamic token/wallet/creator pages, tabs and disclosures at desktop/mobile widths. Compare visible monetary values with their API scope and precision. Record disconnected and unverified-state limits.
6. Fix reproducible defects found during the audit, repeat affected checks and retain a concrete coverage report.
