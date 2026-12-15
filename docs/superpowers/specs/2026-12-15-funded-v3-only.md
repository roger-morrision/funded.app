# Funded V3-only product source design

Date: 2026-12-15
User instruction: Remove all our V2-related product paths and move every live consumer to the latest supported path.

## Decision

Current protected/agency/token V3 is the product contract. Remove executable Funded V2 routers, claims, collection/settlement helpers, legacy success accounting, and obsolete operational commands. Existing V3 consumers use canonical V3 native/accounting proofs; unknown amounts remain unknown. No V2 row, PDA, signature or obligation is relabeled as V3 or recreated as new work.

Current external Pump SDK createV2/buyV2/fee collection, provider /v2 APIs, and independently versioned current identity/isolation/storage/scoring policies retain their actual ABI names. Current shared global router headers and existing numeric error slots retain bytes and numbering. Historical docs, receipts, archives and local worktrees remain preserved. Old HTTP actions may retain generic unavailable tombstones after their execution code is removed.

Remove obsolete V2 contract instructions and layouts from maintained source. Build selection must explicitly select Devnet V3 or Mainnet V3; do not silently choose a network. Preserve V3 seeds, layouts, authority checks, economics, caps and exact original/recovery rules. Remove V2 remaining-account rotation while preserving the V3 authority handoff ABI.

All work is source/local QA. No deployment, push, real keys, native send, funding, provider action or state deletion. Contract source changes require artifact/build qualification and do not automatically qualify an existing deployment. Missing genuine acceptance remains explicit.

## Ownership

Contract specialist owns contract source/tests and necessary Anchor config. Client specialist owns fee-router.js, mint-router-launch.js and focused client tests. Server specialist owns unused old accounting modules, canonical V3 product insight filters, community helper extraction and focused accounting tests. Root owns cross-service imports, history/CLI migration coordination, maintained inventories, documentation, evidence and Git. Staged specialists cover operations/history and independent review once slots open.

## Acceptance

No maintained first-party executable Funded V2 product operation or V2 router derivation remains. Current V3 positive, wrong-owner/wrong-scope, unknown accounting, archive/recovery, and readonly boundaries remain verified. Every remaining V2-labelled reference has an explicit third-party/current schema/historical reason. Native/build and whole-source checks identify their exact tested bytes and any artifact requalification gap.
