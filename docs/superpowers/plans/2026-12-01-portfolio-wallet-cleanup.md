# Portfolio and Wallet UI cleanup implementation plan

> Implement inline with superpowers:executing-plans.

**Goal:** Apply the approved compact Rewards design to Portfolio, Wallet activity, and Profile.

**Architecture:** Keep existing controllers and DOM identities. Use native disclosures for secondary metrics, calculation details, creator tools and activity filters. Share compact presentation through the existing page styles.

**Tech stack:** Browser JavaScript modules, CSS, native details and Playwright with Node tests.

**Spec:** `docs/superpowers/specs/2026-12-01-portfolio-wallet-cleanup.md`

## Constraints and review focus

- Unknown values remain unavailable, partial coverage remains explicit, and wallet changes cannot retain another wallet's totals.
- Preserve exact amounts, filter state, deep links, focus and existing event handlers.
- Keep the current theme and all account and wallet actions.
- Check disconnected, loading, unavailable and public-wallet states.
- Test 320/390/900/1280px layouts, disclosure keyboard controls and active filter labels.

## Tasks

- [x] Add failing behavioral browser tests for Portfolio calculation disclosure, compact holdings, Wallet summary/filter disclosure, and Profile controls.
- [x] Update `index.html`, `holdings-view.js`, and `portfolio-dashboard.css`: three-column holdings, calculation disclosure, compact creator/referral tools with deep-link visibility preserved.
- [x] Update `index.html`, `wallet-detail-view.js`, and `wallet-profile.css`: primary balance, secondary metric disclosure, filter disclosure with active label; preserve tab scope and events.
- [x] Update `profile-layout.js` and settings styles to keep account connection first and preferences progressively disclosed while preserving moved nodes and listeners.
- [x] Run focused browser regressions, existing security gate, build, syntax, source/CSS budgets; inspect screenshots and request independent review.

## Execution ledger

- Approved scope: all three pages, existing theme and actions.
- Baseline: Rewards commit `b7aa46fa`, nine browser tests and 276 security cases pass. Rewards deployed to funded.vip; public UI checked at 390/1280px, all five app/signer/worker services healthy and aligned.
- CCE is unavailable in this shell; use focused repository search and report inability to refresh index/savings.
- Final verification: 17 browser regressions, all 276 security cases, build, syntax and source/CSS budgets pass. Built app integration checked at 390/1280px for all three pages; no page errors or horizontal overflow. Component checks also cover 320/900px.
- Independent review identified the first explicit report action before lazy issue-panel creation. A regression reproduced it; the fix preserves pending report intent and opens the late form. Existing reset/report handlers remain functional.
- Ruling: name the creator disclosure `portfolio-creator-tools` to avoid colliding with the existing transaction recovery mount point. Preserve that separate lifecycle.
