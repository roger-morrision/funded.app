# Native V3 reward funding provenance

The V2 automatic funding queue excludes V3 collections and cannot supply provenance for a V3 reward-vault deposit. Reconstruct the V3 allocation from the actual generation-owned PostgreSQL records and native transactions before the custody adapter can reserve or sign anything.

Root owns a new `server/custody-v3-funding-intent.mjs` and focused portable/native tests. Other agents retain ownership of custody storage, native reward adapters and generation admission. This track does not deploy, load keys, emit SourcePermits, publish funded events or authorize Mainnet.

1. Require actual PG ownership and the actual generation admission, store binding, native connection and current release. Accept only the source collection signature and supported category selector; reject caller amounts, recipients, verifiers or connections.
2. Snapshot the stored launch, collection and settlement. Authenticate the managed launch's private source identity and immutable policy. Fetch the exact native Pump collection and settlement, verify cryptographic signatures/finality, reconstruct collection claim and settlement allocation with fixed maintained verifiers, including cumulative rounding position.
3. Reproduce and compare the saved allocation. Derive the exact SOL community or holder amount, category, beneficiary, holder amount, reward-vault recipient and existing withdrawal ID. Preserve combined holder/X historical compatibility. Other categories require their own fixed typed producer.
4. Recheck current source/release and the unchanged actual stored source tuple across all awaits. Return a private readonly intent capability plus a public descriptor. Copied JSON or another actual store cannot validate it. The capability is neither a funded event nor a signing permit.
5. Test fake ownership and caller-field substitution before dependencies. Use actual PG/FILE/native source membership and signed synthetic RPC transactions for positive provenance and changed signature, allocation, slot, policy, source, category and concurrent state mutations. No external network or live financial actions.
6. Integrate later by static imports into the global custody adapter. A funded-event capability requires its exact archived full original, native terminal proof and an immutable allocation-member CAS; readonly intent preparation alone cannot mint it. Keep all existing per-flow costs, budget floors and wallet-paid X policies.

Completion of this engineering track cannot establish financial readiness. Resident signing, all-writer integration, independent review and genuine Devnet acceptance remain separate required work.
