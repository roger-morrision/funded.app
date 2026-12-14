# Custody Native Agency Adapter Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. This owner edits new agency modules/tests/helpers only, plus root-authorized exact public price-reference pin checks in the two Core files. Root and financial_review own physical residency, private dispatch and global ledger policy.

**Goal:** Produce fixed, independently verified agency buyback and native promotion-billing costs/terminal facts without signing, sending or treating external publisher acknowledgement as native payment.

**Architecture:** An actual root-readonly price allowlist is byte-pinned in the existing resident component configuration and matched to the native activated price role. New agency adapters reconstruct immutable native intents, exact message/account/source/cost facts and terminal original deltas. Fixed price review and publisher verification remain independent requirements; no callback/JSON capability or new financial permission is introduced.

**Tech Stack:** Existing Solana SDK/native readers, actual PG/FILE generation ownership, maintained price and agency verifiers, Linux readonly-file checks; no new dependency.

**Spec:** Root agency task and [global custody producer plan](2026-12-14-global-custody-native-producer.md).

## Constraints

- Preserve exact configured price order/daily caps (at most 1/5 SOL), priority cap10000lamports, independent price confirmation, native liquidity clip25bps, observation age[-5,60]seconds and10% cross-source market-cap tolerance. Stricter actual allowlist caps remain stricter.
- Preserve authority floor3SOL with existing agency >= comparison and existing conservative rent maximum; principal belongs to the category7 PDA, not the authority's fee/rent liability.
- Price principal reservations require financial_review's global priceSigner lock/accounting across all relevant unknown originals. No age-out, re-sign or replacement is inferred.
- No legacy executor/journal, Core dispatch, signer/client or Mainnet edits. No live price publisher/RPC/financial operations, SSH or SourcePermit activation. Native market/external quote fixtures are synthetic engineering evidence only.
- Promotion native billing and current external publication are separate proofs. Caller posted/verified flags and HTTP acknowledgement grant no payment authority.

## Tasks

- [ ] RED then GREEN exact PRICE_SIGNER_CONFIG_FILE/PRICE_SIGNER_CONFIG_SHA256 inclusion in component hash, accessor/partial rejection, default hash compatibility. Reject other selected-resident PRICE_SIGNER key-role fields; do not broaden the prefix in the digest.
- [ ] Implement new custody-native-agency-price.mjs actual readonly regular/root-owned/non-symlink bounded public policy loader and private deny-only capability validator. Match current owned generation/connection/program/native price signer; no filesystem or verifier injection.
- [ ] Implement fixed agency-buyback-v1 input/message/source/cost facts using maintained native/price rules and immutable per-agent action identity. Return exact policy.agencyPriceBudget facts for private ledger enforcement; no physical grant.
- [ ] Implement fixed agency-promotion-v1 native billing facts and exact terminal receipt/deltas, keeping external publication proof separate and unsupported when no actual verifier capability exists.
- [ ] Add portable/native negative and positive engineering cases for byte binding, actual ownership, before/after context, native funding/roles/message, fee/rent/principal, terminal original and external-ACK refusal. Preserve maxRetries0 transport contract outside this adapter.
- [ ] Freeze exact new agency/Core-reference source/test hashes, required-case inventory, actual-tested/unsupported boundaries, and all old artifacts unchanged. Root owns independent review and physical integration.

## Bounded readonly checkpoint

`prepareCustodyAgencyBuyback({context,mint,agent,lookupAddress})` uses actual private generation/PG ownership, native creation plus indexed native agency funding, fixed canonical pool/market readers and the pinned public price policy to construct an unsigned two-signer request. `deriveCustodyAgencyIntent({request})` is pure construction only. `verifyCustodyAgencyQuote({context,request,wire})` independently verifies the current native source, native full funding signatures, exact canonical message and original lifetime, current thresholds/liquidity, independent Kraken price review/simulation, actual total fee and conservative rents. It returns facts, never a capability.

The fixed request kind is `agency-buyback-v1`, phase `buyback`, legacy-compatible intent ID `agency:<mint>:<agent>:0`, and exclusive resource `agency-vault:v1:<program>:<actual category7 vault>`. Permanent aliases bind the native mint/agent and actual buyback receipt. A retained legacy agency journal row for the same mint refuses fresh preparation; no unknown original is silently imported, deleted or replaced. `policy.agencyPriceBudget` contains the actual pinned priceSigner, exact public-policy byte hash, configured order/daily caps and quoted principal. Financial-review's private ledger owns cross-generation daily principal holds and per-required-signer CAS/archive, separately from authority fee/rent reservations.

`verifyCustodyAgencyTerminal({context,descriptor})` returns native buyback-only terminal facts after checking the exact retained fully signed wire, both cryptographic signatures, native finalized status/transaction, immutable receipt and burn CPI, exact pool-to-burn token movements, unchanged price-signer balance, authority fee/rent debit and finalized effective code/context. It performs no transport, journal mutation, settlement publication or permission issuance. Transport's `maxRetries:0`, one-original lifecycle and late partial/full archive belong to the separate private custody producer, not this facts module.

`agency-promotion-v1` quote and terminal paths explicitly remain unsupported. Root confirmed the maintained injected `publisher.verifyPost` and outbox JSON cannot supply an actual private provider-delivery proof. A separate fixed provider-delivery intent/verifier producer is queued; no new promotion billing signature, native promotion-payment proof or publication completion is claimed here. No physical independent price-resident wrapper or price-only sign decision is implemented; ordinary residency still refuses PRICE_SIGNER_KEY_FILE.

Engineering coverage uses actual owned disposable PG/FILE, actual readonly root policies and captured approved public ProgramData. Native transactions/accounts/execution and both external price responses are synthetic, with an explicit network-none test preloader installed before the fixed readers capture fetch/time. This does not execute the SBF program or query a live price/publisher. The positive launch/buyback/terminal fixture uses SPL Token; Token-2022 end-to-end qualification is not claimed. No Mainnet, secret loading, signing service, SourcePermit or deployment is activated.

## Version3 isolation and terminal conservation correction

The frozen version1 tarballs remain unchanged. Independent review reproduced an accepted terminal with a one-lamport change to an unrelated readonly account. Its synthetic landing fixture also omitted the principal credit to the pool and allowed an unrelated policy-account rent loss. Those fixtures could establish neither complete native conservation nor actual terminal expense.

The corrected fixture uses the actual version3 custody initializer, separate app/primary-writer identities, root-readonly public price references in the resident component only, maintained signed launch and agency-funding readers, and the same synthetic market transport. Price-policy loading requires the actual private custody-bootstrap validator. A caller boolean, copied context or proxy cannot establish that owner. No independent price key is introduced.

Terminal conservation uses the exact transaction's pre/post balances and token metadata. The authority pays its fee and persistent account-rent topups; temporary quote-account rent is refunded. The quote account closes, its prior donation returns to the category vault, and the donation-adjusted principal equals credits to the canonical WSOL pool and fee accounts. Base-ATA, receipt and volume-account rent stays distinct from principal. Every other native balance remains unchanged, and the sum of all balance changes is exactly the negative network fee. Existing conservative quote maxima, order/daily policy, priority ceiling and inclusive three-SOL floor remain unchanged. The corrected default synthetic expense is 12,011,125 lamports, replacing the invalid version1 fixture's 4,010,000-lamport attribution.

Pool and fee-account balances may change between quoting and landing; the verifier does not compare their transaction-local balances with an earlier liquidity observation. Historical fee proof also survives recipients subsequently closing their WSOL accounts. These are synthetic metadata regression cases, not live concurrent-AMM or SBF execution qualification.

The verified protocol split is retained in the immutable quote facts, so native terminal recovery does not depend on the mutable public launch index still existing. Native delivery proof and cost attribution share one captured transaction metadata sample. Lookup-table addresses are normalized before metadata cloning to preserve exact native account resolution.

The global native-proof module's snapshot connection has a private WeakMap identity, minted only after actual retained-original/native verification. Its exported lookup is read-only; no public registration constructor or caller proxy can manufacture that identity. Static agency dispatch and global price-principal ledger tests follow independent review of this correction. Positive physical price signing, provider-backed promotion billing and SourcePermit issuance remain unavailable.

## Current isolated global-ledger integration

After independent closure of version2, the global quote and terminal modules statically dispatch only `agency-buyback-v1` to these fixed readers. The new actual version3/isolation2 four-role tests reserve an independently verified native quote, durably retain a full synthetic two-signer original in the private writer, and publish its same-transaction lookup-table terminal proof. They preserve the separate 10,000,000-lamport category principal and 12,011,125-lamport actual authority expense. Five distinct managed source vaults share the same 50,000,000-lamport price-principal budget; a sixth cannot reserve. Concurrent native milestones on one category vault produce one unresolved reservation. Both denial cases retain the first reservation and its permanent signing consumption.

The preserved version2 artifacts are historical immutable inputs; current integration has a separate freeze. The 23 native adapter/provenance cases and three global-ledger cases pass separately against current actual isolated owners. Twenty-five focused portable cases include nine agency, four monetary-policy, ten paired-proof and two transaction-version regressions. The QA clusters have no network, use synthetic native/market observations and test keys, and use TRUST authentication for these role/factory tests; separate SCRAM qualification does not establish deployment HBA. No price-only resident, real price signature, send permission, promotion payment, SourcePermit or live financial acceptance is provided by this integration.
