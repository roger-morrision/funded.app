# Retired token cleanup and remaining readiness — 15 December 2026

The permanent retired-Devnet mint exclusion is enforced in source across token caches, discovery, wallet display history/holdings, metadata/artwork, homepage SSR, directory/review/alert/creator and featured projections, plus browser favorite rows and counts. The inventory retains its actual meaning: 84 previously deleted Devnet mint IDs, not a recovered list of thirteen historical Funded V2 assets. Current V3, standalone paid listings, paired assets and the same mint address on Mainnet remain supported. Financial originals, shared guest storage and archives remain preserved.

## Live data maintenance

Read-only inspection on 15 December found no historical product-scope marker in any public table in the active Devnet database, active Mainnet database or retired Devnet database. All 62 registered launches in the retired database use the current V3 scope. Active Devnet and Mainnet each have zero registered launches, collections and settlements. Mainnet's external market cache is not a Funded product-version registry.

Three stale `market_activity` cache rows for permanently excluded mint IDs remained in the dormant `funded_devnet` database. A reviewed cleanup completed at **09:06:49 Bangkok time (02:06:49 UTC)**. A private, fsynced backup and immutable plan were preserved before deletion. The transaction locked all 28 pinned public tables, checked their row fingerprints, deleted exactly those three Devnet cache rows, then verified all 27 other table fingerprints and the exact 96 surviving cache rows before commit. The 62 V3 launches and 56 collections remained unchanged. All container/runtime bindings, including Mainnet, were preserved. This was derived-cache maintenance, not a deletion of financial receipts or on-chain transactions.

The historical exact thirteen-mint V2 manifest was not found in the available bounded metadata search. Therefore unknown external-cache or browser-storage assets are not certified by inferred version, token name, schema version or age. Specific mint IDs remain necessary for further targeted orphan identification. On-chain history is immutable.

## Source verification

Independent review is complete. The exact frozen source passed 2,384/2,384 regression cases, including all 2,301 required cases across 371 files. The unit selection remains 393 passing cases in 99 files. Offline production integration passed all 177 required cases: 181 passes and one existing nonrequired Windows platform skip. All prior regression cases remain; eleven added cases reproduce the cache, history, route, metadata, registry and browser failures fixed here. Counts overlap and must not be summed.

Six focused files passed 52/52 cases. Actual PostgreSQL TEMP-table checks passed six page/count scenarios across both networks, including empty pages and historical/current duplicate precedence. Syntax (2,105 files), source-size budgets (2,401 files), CSS limits, writer census and V3 source checks passed. Both Devnet and Mainnet read-only production browser builds passed; Mainnet admission remains disabled. [Exact source, verification, maintenance and preservation evidence](evidence/retired-token-cleanup-2026-12-15.json).

The subsequent [Devnet app deployment](devnet-preview-deploy-2026-12-15.md) completed at **11:02:40 Bangkok time (04:02:40 UTC)** with application revision `e30643dd`. Public browser and namespace checks returned health200/readiness503 with admission false; the retired-token exclusions are now deployed. Mainnet container bindings remained unchanged. This app-only read-only preview deployment does not establish financial readiness or activate Mainnet.

## Remaining financial readiness

The subsequent [Mainnet closeout](mainnet-closeout-status-2026-12-15.md) records additional handoff, lifecycle, archive, and funding-observation repairs, the current contract CI review mismatch, and fresh payer/cost evidence. The financial integration and genuine acceptance gates below remain open.

These are distinct from the cleanup defects and remain open:

- Private standard launch/setup and browser handoff: current admission still refuses router initialization and registration publication without the complete private producer and independently approved platform economics.
- Additional financial family producers and trade/referral/paired route composition. The implemented reward-vault backend does not grant execution to every adapter; paired creator/referral/X capabilities remain unavailable. Agency provider delivery and independent billing also remain incomplete.
- Mainnet application wallet collection, transport and launch submission integration; current browser/readiness guards remain in place.
- Genuine Devnet owner/X/wallet/admin journeys, current-policy ordinary-day rewards, authentic community/1,000-recipient cohorts and native history, accepted-send recovery, restore/rotation/host recovery and endurance.
- After Devnet closeout: the exact Mainnet executable/release, independently approved economics/custody/guardian/cold-owner packet, current funding quote and complete budgets, then all 14 selected-program live cases. The historical zero-payer quote is dated evidence and does not price a newly rebuilt artifact. The existing 15 SOL ceiling, including 3 SOL reserve, remains unchanged.

The old paused-process retirement is complete under the owner's testing reset and is not a remaining blocker. Source tests, successful cache cleanup and local Git integration do not establish live financial acceptance or Mainnet deployment readiness.
