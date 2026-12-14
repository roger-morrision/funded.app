# Paired Creator, Referral and X Claim Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Root selects the execution method and owns integration; this planning task authorizes no implementation or runtime action.

**Goal:** Complete new-generation Devnet creator, referral and X claims in their actual paired token, with owned durable originals and exact native payment attribution.

**Architecture:** Add a private PostgreSQL journal to the existing application store factory and use it for every authority-signed paired phase, its custody reservations and the single-leaf paired-X schedule. Creator/referral withdrawal and paired-X funding share canonical withdrawal construction/proof; paired-X setup, reserve, cycle and payout use a separate typed executor while retaining `kind:'x'` and the historical payer allocation. Reuse pure account/instruction/proof code, not generic X execution or the existing sign-before-archive transport.

**Tech Stack:** Existing Node ES modules, `pg`, Solana SDK/SPL helpers, node:test, isolated native PostgreSQL and existing Rust/LiteSVM harness; no new dependency or assumed program upgrade.

**Spec:** `docs/devnet-first-recovery-prerequisites-2026-12-14.md` (paired ABI/payer/scheduler sections), `docs/devnet-testing-reset-deployment-plan-2026-12-14.md`, and the owner's instruction to complete Devnet flows before Mainnet. Read-only source baseline: `bee1b7afbbfd629140a31c5a10c6768c175fd032`, with pending reset-preview changes. Historical comparison: `559b6e26:server/paired-token-wallet-claims.mjs`, `server/paired-token-x-claim.mjs`, and `server/routes/paired-token-claims.mjs`.

## Global Constraints

- Start implementation only after root commits/selects the integrated preview checkpoint. Preview stays API-only with financial admission false until separately reviewed generation admission and functional acceptance.
- Devnet only; Mainnet release/signing/admission remains unchanged. Preserve the 15 SOL Mainnet ceiling including its protected 3 SOL reserve, immutable receiving wallets and every closed/consumed original.
- Preserve the protected authority floor of 3,000,000,000 lamports, actual fee/rent quotes, all existing policy limits and one-use reservations. Do not copy the developer 20,000,000-lamport daily cap or community-specific cost caps onto paired claims; no paired daily cap was established by the inspected source.
- The claiming wallet pays funding/withdrawal network fees and its creator/referral ATA. The authority pays the withdrawal receipt (121 bytes), referral approval (124 bytes), X-vault ATA, reward vault (73 bytes), automation (233 bytes), reserve/cycle and downstream X payment expenses where required. No downstream wallet-fee approval or rent transfer to the user is introduced.
- No original is removed, renewed, replaced or rebroadcast after a signing/transport reservation, including unknown acknowledgement, expiry, finalized failure or closed cycle. Missing historical bytes stay historical reconciliation-only; reset does not manufacture them.
- Generic scheduler X exclusion, generic chain X recovery-only behavior and SOL-only `xWalletContext` remain intact. Do not relabel paired X as creator/community or reuse `recipient-wallet-v1` to change its payer policy.
- First supported asset set: initialized standard SPL mints and extension-free Token-2022 mints with verified account allocation/ownership; reject fee-bearing/unknown extensions and frozen/delegated/unsupported accounts before approval/signing. Exclude both wrapped-native mint variants from this paired-token path. Unsupported assets remain explicitly unavailable with balances preserved.
- Fresh-generation admission must select genuinely eligible coin/source identities and reject legacy/quarantined originals before signer access. The separate generation guard/custody coordination work must cover all writers before broad worker enablement; this journal alone proves no global reserve guarantee across other journals.

## Review Focus

1. Concurrent creator/X/referral requests and restarts must select one original per withdrawal/phase, with no loss of wallet signatures or duplicate token entitlement.
2. A failed COMMIT, archive readback, signer acknowledgement or RPC acknowledgement must retain uncertainty and prohibit another signer/send.
3. Quote mint, beneficiary and fee/rent attribution must be proven from the exact transaction; the withdrawal account alone does not encode all of them.
4. Native funding must precede paired-X entitlement publication, with no PG-to-FILE publication gap and no generic X execution bypass.
5. Malformed/pending/partial client outcomes must retain exact token balances and prior SOL successes; paid requires a same-original verified payout, not a status/account-existence label.

## Verified Source Boundaries and Reuse

| Existing owner | Reuse / restriction |
| --- | --- |
| `server/postgres-store.mjs:createPostgresStore` | Owns `observePostgresDurability(new Pool(pgPoolConfig(...)))`; install the private paired repository here using this exact pool/ensureReady. No caller pool, second store, FILE fallback or `databaseUrl` label establishes ownership. |
| `server/postgres/ledger.mjs` | `readState` and `update` operate enumerated buckets; update can delete/replace values. Do not add raw paired archives to generic/public buckets. Use an explicit private table and narrow transitions. |
| `server/process-store-ownership.mjs` | `ownProcessStore` spreads/wraps top-level enumerable methods. Preserve the real factory brand through this wrapper; nested capability methods need explicit operation tracking/drain. Lost write-finalizer acknowledgement already latches the process lifecycle; paired admission must also poison its own owner until reopening. |
| `mint-router-v3-token.js` | Reuse PDA derivation and exact approval/disbursement encoding. Strengthen saved context validation; do not rebuild a returned wallet approval from current claimable balances. |
| `wallet-paid-claim.mjs`, `launch-wallet-message.js`, `wallet-claim-ata-rent.mjs` | Reuse wallet signature/business-message comparison and existing bounded priority policy (1,400,000 compute units; maximum priority 5,000,000 lamports), plus supported ATA rent sizing. Add canonical wire/signature validation and frozen preparation binding. `walletClaimExpiry`'s `height+151` is not an authenticated exact expiry for a wallet-substituted blockhash. |
| `reward-payout-journal.mjs` | Reuse `requirePayoutAttempt`, `finalizedPayoutAttempt`, `payoutIntentHash` and the token canonicalizer after extracting/exporting it without changing generic execution. These separate coin `plan.mint` and `plan.manifest.asset`. Its fresh send callback presently runs after signing; it is not the new pre-sign journal. |
| `reward-expiry-attempt.mjs`, `reward-committed-context.mjs`, `reward-account-codec.mjs`, `reward-payout-evidence.mjs` | Reuse effective ProgramData-at-transaction verification, committed reserve/cycle/payment decoding and exact token payout proof. Existing generic expiry/recovery remains original-only for X; no automatic new expiry/cleanup phase in the paired executor. |
| `automatic-reward-chain.mjs`, `reward-finalized-send.mjs` | Reuse pure PDA/account/canonical construction after narrow extraction. Do not call `ensureVault`/`ensureReserve`/`ensureCycle` as unjournaled side effects or reuse `finalizedSend` (signs first, RPC retries 2). |
| `direct-reward-scheduler.mjs`, `reward-scheduler.mjs` | Reuse manifest/id concepts, not caller `balanceDeltaVerified:true` entitlement creation. Keep fresh X exclusion in `execute`; the new typed paired executor owns its one selected X plan. |

The Rust ABI is present in `contracts/funded-fee-router/programs/funded-fee-router/src/instructions/token_fees_v3.rs`, `instructions/reward.rs` and `state.rs`. Coin-derived reward vaults already support a different quote-token asset in reserves/cycles. No missing external ABI or required Rust change was found.

## Shared Contracts for Parallel Journal and Proof Work

All addresses are canonical base58, amounts canonical nonnegative decimal strings (positive when spending), hashes lowercase SHA256, wires canonical base64 of at most 1,232 bytes. An intent pins `version:1`, `generationId`, `cluster:'devnet'`, genesis, program/hash, coin/creator/quote/token program/decimals, kind, optional referral level/X user ID, receiving wallet, authority, policy/automation hashes, category/beneficiary, exact amount, ledger withdrawal/release anchor, withdrawal ID/PDA, all ATA/owner addresses, payer allocation, source membership, and preparation/context slots. Hash a canonical serialized intent; the client cannot choose its identity or amount.

`paired-claim-intent.mjs` produces:

- `buildPairedClaimIntent({generation,context,launch,share,wallet,xUserId}) -> {intent,intentHash,resourceKey}`.
- `buildPairedClaimTransaction({intent,phase,before,blockhash,priority?}) -> Transaction` (pure; phase exact allowlist below).
- `requirePairedClaimOriginal({intent,phase,before,original}) -> {transaction,messageHash,wireHash,signature}`; reconstruct message, verify required signer mapping/signatures, original wallet contribution and canonical bytes.

`resourceKey` serializes generation/program/coin/quote/category; lock it for admission. A permanent unique intent identity additionally includes beneficiary and withdrawal anchor. Unknown signed work holds the category resource; a later growing ledger does not evade it. Setup phases use generation/program/coin/namespace resources so simultaneous claims cannot sign duplicate setup originals.

The factory-created, privately branded journal exposes no pool/raw SQL or arbitrary financial mutator:

- `reserveIntent({intent,intentHash,preparation}) -> {created,row}`; identical replay reads the saved original, mismatches refuse.
- `readIntent({generationId,intentId}) -> PrivateIntentRow`; `readWalletSummary({generationId,wallet,xUserId}) -> sanitized rows` (never full wire).
- `retainWalletApproval({intentId,expectedRevision,phase,transactionBase64}) -> row` after exact wallet-only canonical validation.
- `reserveSigning({intentId,expectedRevision,phase,messageHash,costQuote}) -> {ticket,row}` once; no lease permits re-signing.
- `archiveSigned({intentId,phase,ticket,original}) -> row` after acknowledged durable COMMIT and exact uncached readback; signed bytes are retained even when post-sign freshness/cost checks subsequently refuse transport.
- `reserveTransport({intentId,expectedRevision,phase,wireHash}) -> oneUsePermit`; durable reservation precedes one application invocation of raw send, `maxRetries:0`. Restart/timeout/lost ACK is reconciliation-only, even if no returned signature is known.
- `publishVerified({intentId,phase,expectedRevision,proof}) -> row`; accepts only the native verifier's in-process proof capability, checks its saved pins again under lock. On restart re-prove native facts; copied JSON booleans are not proof capabilities.
- `publishPairedXEntitlement({intentId,expectedRevision,fundingProof,plan}) -> row`; creates the immutable single-leaf plan atomically with verified funding in the same PG transaction/table.
- `markTransportOutcome({intentId,phase,permit,status})` only allows the reserved transition to submitted/uncertain; outcome labels grant no re-send. `stop/drain` joins all owned operations.

The proof module consumes the same intent/original and produces `verifyPairedClaimPhase({connection,intent,phase,before,original,expectedContext}) -> VerifiedPairedPhase|null`, with immutable pins, signature/message/wire hashes, actual transaction slot, ProgramData/account context slots, exact asset units and an itemized native fee/rent/payer statement. Journal and proof work can proceed in parallel after root freezes these field names; neither implements route activation independently.

## Tasks

### Task 1: Actual-factory private PG journal and owned transitions

**Files:** create `server/postgres/paired-claims.mjs`, `server/paired-claim-journal.mjs`; modify `db/schema.sql`, `server/postgres-store.mjs`, `server/process-store-ownership.mjs`; tests `tests/native-linux/paired-claim-postgres.test.mjs`, `tests/security/paired-claim-journal.test.mjs`.

**Storage:** one dedicated `paired_claim_journal` table, keyed by generation/intent, with revision, resource key, immutable intent hash and JSONB phase/plan payload. Do not enumerate this table in generic ledger reads, public reports, auth state or `state_entities`. Use transaction locks/unique keys for category/setup namespaces and expected-revision CAS. Keep all original versions/terminal evidence; no generic delete/reset API. Query actual transaction `synchronous_commit`, server `fsync` and `full_page_writes`; refuse unsafe durability and poison ownership after uncertain finalizers/idle-pool failure.

**Ownership/lifecycle:** private factory registry binds the actual store/repository/pool. Add an explicit wrapper alias relationship in `ownProcessStore` so a caller-labelled store fails ownership while the real wrapped factory store succeeds. Route access is a narrow factory method; every returned journal method runs/tracks its complete DB transaction, COMMIT/ROLLBACK and release. Coordinate `stop/drain` with application shutdown before the shared pool closes.

- [ ] Write RED tests against actual isolated PG: wrapper ownership accepted; fake store/pool labels refused; raw archives absent from generic/public reads; concurrent same-resource admission has one winner; stale revision, signature replacement/deletion and terminal reopening refuse.
- [ ] Add RED tests for real post-COMMIT lost ACK, unsafe durability, restart, signer ticket without wire, late wire archival, transport reservation crash/lost ACK, callback errors and drain-through-finalizer. Expected signer/send counts remain at most one; unresolved rows survive.
- [ ] Implement the shared journal contract and private schema; keep every failed/expired/finalized original. Reserve contextual authority fee/rent commitments before signing, and include all unresolved paired reservations at signing and transport floor checks. Preserve current budget constraints; do not imply this coordinates unrelated workers.
- [ ] Run `node --test tests/security/paired-claim-journal.test.mjs` and the repository's explicit disposable native-PG runner for `tests/native-linux/paired-claim-postgres.test.mjs`; obtain GREEN before root integration/review.

### Task 2: Canonical paired intent, withdrawal/setup proof and cost attribution

**Files:** create `server/paired-claim-intent.mjs`, `server/paired-claim-native-proof.mjs`, `server/paired-claim-costs.mjs`; reuse existing token builders; tests `tests/security/paired-claim-native-proof.test.mjs`, `tests/native-linux/paired-claim-native-proof.test.mjs`.

**Native contract:** require same-signature finalized success, exact archived message/all instructions/metas/signers and all account keys (including any loaded keys), finalized genesis, effective reviewed ProgramData hash with deployment slot strictly before the transaction, and fresh context at/after that slot. The 121-byte `MintWithdrawalV3` layout is discriminator `[0,8)`, withdrawal ID `[8,40)`, coin `[40,72)`, category byte 72, recipient `[73,105)`, amount u64 at 105, timestamp i64 at 113. Its PDA additionally binds coin/quote/withdrawal ID; beneficiary and quote are proved from the exact disbursement instruction, not invented receipt fields. Referral approval is 124 bytes and must bind the same ID/coin/category/beneficiary/recipient/amount, bump and consumed=true.

Require category source ATA debit and recipient ATA spendable credit exactly equal the amount in the transaction-local pre/post token metadata, correct owner/mint/program/decimals and no unrelated token/native movement. Native balances must attribute the user's exact network fee/optional permitted priority and own ATA rent separately from authority receipt/approval/X-ATA rent; global before/after balances are insufficient. Current ledger withdrawal/released totals support conservation/context checks, not attribution in place of local transfer and immutable receipt proof. Authenticate automation recipients and source policy; account existence alone does not prove setup was performed by this journey.

- [ ] Write RED mutations for wrong quote/program/token owner/recipient/X account/level/beneficiary/amount, fake or wrong-sized receipt, wrong PDA, consumed approval mismatch, substituted message, unrelated transfers, fee/rent payer swaps, stale code/context and concurrent ledger growth hiding a different payment.
- [ ] Implement exact per-phase canonical builders/proofs. Setup proof covers newly created automation/vault/ATA/reserve/cycle with exact message, payer rents and immutable resulting fields; pre-existing dependencies require authenticated finalized identity and are never reported as newly paid setup.
- [ ] Run proof tests to GREEN, including SPL and extension-free Token-2022/ImmutableOwner allocation; fee-bearing or unknown extensions must refuse before signing. Do not widen the supported asset set by merely loosening `walletClaimAtaRent`.

### Task 3: One-original paired transport and creator/referral route journey

**Files:** create `server/paired-claim-transport.mjs`, `server/paired-claim-service.mjs`; modify `server/routes/paired-token-claims.mjs`, `server/paired-token-wallet-claims.mjs`, `server/v3-routes.mjs`, `src/features/shared/wallet-claim.js`; tests `tests/security/paired-claim-service.test.mjs`, `tests/native-linux/paired-claim-transport.test.mjs`, extend the maintained paired/client tests.

**Interfaces:** service `prepare({session,mint,kind,xUserId}) -> wallet approval|pending|paid`; `submit({session,intentId,approvedTransactions}) -> paid|partial|verification-pending`. Transport `executePairedPhase({journal,intentId,phase,before,transaction,walletApproval?,authority,connection})` uses Tasks 1–2, no caller archive/sign/send callbacks that can substitute another message.

- [ ] RED: missing automation is journaled before authority signing; origin/receiving wallet/creator or recorded referral upline fail before signer; one wallet owning several levels receives independent immutable per-level originals, with exact partial totals and no duplicate approvals on retry.
- [ ] Save the unsigned preparation and server-issued blockhash/lifetime before returning approval. Introduce a paired-only approval marker so the client preserves that blockhash (leave ordinary SOL/X refresh behavior unchanged). Allow only the existing bounded priority prefix; once the wallet-approved message is accepted it is immutable. Reject a changed blockhash/approval without authority signing; never use `height+151` as an exact replacement/expiry authorization.
- [ ] Execute: fresh native/network/policy/generation/balance context → durable signing CAS/cost reservation → sole authority signing → archive all signed bytes even if late checks fail → acknowledged readback → fresh context/lifetime/floor check → durable one-use send reservation → one raw send with RPC retries disabled → same-original reconciliation/proof publication. A crash after reservation may sacrifice automatic delivery; it never grants an extra send.
- [ ] Recover saved intent/phase before preparing or requesting any wallet approval. Expose sanitized statuses and only native-verified `amountUnits`; no signature-only success, no raw archive in HTTP. Keep current 503 gate until owned admission/service is actually wired and tested; enable creator/referral capabilities from real service readiness, not flag-only labels.
- [ ] GREEN focused service/native transport and existing combined/client regressions. Re-run fresh-read disablement, malformed listing/amount, partial and simultaneous SOL-success cases.

### Task 4: Dedicated typed paired-X phased executor and private PG plan

**Files:** create `server/paired-x-context.mjs`, `server/paired-x-phases.mjs`, `server/paired-x-claim-service.mjs`, `server/paired-x-plan-store.mjs`; replace the paired-X unavailable helper only with this owned path; extract pure token payout canonical construction from `reward-payout-journal.mjs` as needed; tests `tests/security/paired-x-phases.test.mjs`, `tests/native-linux/paired-x-journey.test.mjs`.

**Typed context:** `flow:'paired-x-token-v1'`, `kind:'x'`, `feePayerMode:'wallet-funding-authority-downstream-v1'`, coin/quote/token program/decimals, authenticated X user/receiving wallet, immutable funding withdrawal/intent/signature/proof hash and amount, single derived cycle ID/root/leaf identity. Reject every mismatch rather than adapting the existing SOL-only `xWalletContext`.

**Phase allowlist/order:** shared automation setup → reward-vault setup → wallet-paid paired withdrawal into the authority-funded canonical X-vault ATA → verified funding/entitlement publication → authority-paid reserve initialization → authority-paid receipt-mode token cycle creation → authority-paid ATA/receipt-mode token payout. Setup dependencies already authenticated at finalized context may be reused without a new signer/send; every newly created transaction goes through the same journal/transport. No bitmap, holder indexing, generic scheduler tick, automatic expiry or cleanup is needed for this one-leaf journey.

- [ ] RED: unsigned/unattributed funding cannot create a schedule; funding proof replay cannot create two plans; changed wallet/X/source/quote/cycle/leaf refuses; pending or failed funding never starts reserve/cycle/payout; each phase survives restart/lost ACK without another original.
- [ ] Atomically publish funding proof and its one-leaf manifest in the same private journal row/PG transaction. Derive deterministic cycle identity from the original funding intent/signature; preserve `kind:'x'`. The plan adapter exposes only the selected plan/leaf snapshots needed by pure committed-context/payout verifiers; it does not forward arbitrary generic schedule mutation into the application ledger.
- [ ] Reuse `requirePayoutAttempt`/`finalizedPayoutAttempt` with the archived authority-paid token payout and immutable plan; require the exact 100-byte RewardPayment, transaction-local token delivery, reserve liability/cycle accounting and effective code. Do not call generic `submitLeaf` to evade its X restriction, nor call `recordDirectFunded` with a caller boolean.
- [ ] Mark X paid only after the final native payout proof. Store/report funding user fees in SOL and token amount received in quote-token units separately; never subtract SOL fees from token units or invent an exchange-rate net. Partial/pending remains explicit and bound to the original receiving wallet.
- [ ] GREEN journey/native tests; retain negative tests proving generic scheduler/chain fresh-X denial and SOL-only context validation remain unchanged.

### Task 5: Exact Devnet bytecode and real end-to-end acceptance

**Files:** add Devnet-feature VM coverage beside `contracts/funded-fee-router/programs/funded-fee-router/tests/rich_assets/paired_delivery.rs` and `paired_rounding.rs`, add `tests/native-linux/paired-claim-e2e.test.mjs`, register meaningful tests in `config/security-tests.json`; root owns deployment/generation configuration and evidence.

- [ ] Verify/provide the actual Devnet-feature ELF and its provenance before claiming VM compatibility. Recorded configured identity is program `9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf`, ProgramData SHA256 `1210b68e76dc6c4fdf27918ac34439613a72a66ab2c6d14ed11c6351fcd9eddf`, ELF SHA256 `bf86cb2ba9e3a8c6f67c40f2446d50dec47b112114990e326754d984de5a14bc`, 1,265,936 bytes, configured upgrade slot 528615424. These recorded identities are not fresh deployment proof. The prior audit found no ELF at the checkout's expected `target/deploy` path and no `FUNDED_ROUTER_TEST_SO`; this planning task did not inspect private archives or retrieve/build binaries. Obtaining/verifying the artifact is an engineering input, not an external ABI blocker. A differently hashed new build is not proof of the configured live bytes and this plan authorizes no upgrade.
- [ ] Existing paired delivery/rounding modules are gated to `mainnet-v3-program` in `tests/rich_assets.rs`. Add equivalent real Devnet-feature cases for automation-approved creator/referral/X withdrawal, carry rounding/dust, exact quote delivery, fee-token rejection, wrong recipient/category/quote, replay, reserve/cycle/payment and payer rent. Run the actual Devnet ELF, not a Mainnet-feature substitute or mocked program.
- [ ] GREEN real-PG + exact-bytecode interrupted/concurrent/restart tests spanning setup, funding, entitlement, cycle and payment; preserve all originals and show no duplicate signer/send invocation or cross-store publication dependency.
- [ ] Root runs the full required security/source/build/native checks and independent integrated review. Keep every unsupported asset/legacy case explicitly unavailable; tests establish implementation behavior, not historical recovery or live financial success.
- [ ] Separately, after generation/custody isolation is reviewed and operational actions are authorized, root exercises genuinely fresh Devnet creator/referral/X flows with native receipts, payer fees/rents, same-original recovery and negative cases. Only these observed results may establish functional Devnet acceptance. The initial fresh API-only preview and this plan do not.

## Remaining Explicit Edges and Handoff

- Historical signature-only/missing-wire paired-X rows and any previously unjournaled creator/referral attempt remain held; do not import them into a new signing journey or declare them paid from a current balance.
- Initial extension policy intentionally excludes transfer-fee/hook/confidential/other TLV mints, frozen/delegated accounts, wrapped-native quote variants, authority rotation across an existing original, bitmap payout, expiry/replacement and optional rent cleanup. Each requires a separately proved extension, not a status exception.
- Cross-worker custody reservations and fresh-mint/source admission are still necessary before enabling all financial roles together; a paired-only 3 SOL check cannot reserve another worker's spend. Preserve the limits rather than claiming a global guarantee this implementation has not supplied.
- Parallel boundary: Task 1 owns only schema/factory/ownership/journal/tests; Task 2 owns only intent/proof/cost modules/tests. Freeze the shared contracts above first. Task 3 integrates them after review; Task 4 adds the dedicated X continuation; Task 5 establishes actual bytecode/functional evidence. Root resolves shared file edits and commits after the preview checkpoint.
- Self-review: all five review-focus classes have an owning RED regression task; typed X payer mode remains distinct from SOL X, private PG ownership survives the process wrapper, no arbitrary pool/serialized proof label is admission, and no fresh generic X execution is enabled by this design.
