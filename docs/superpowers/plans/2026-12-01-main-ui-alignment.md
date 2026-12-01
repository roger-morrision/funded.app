# Main UI alignment

**Goal:** Match Rewards, Portfolio and Wallet to the audited Home/Explore design while retaining gold key metrics and framed payment cards requested by the user.

**Architecture:** Reuse existing gold, panel, compact-token and selected-control tokens in the owning stylesheets. Keep markup, controllers, receipt/claim behavior and the approved compact layouts unchanged.

**Reference:** `.agents/skills/funded-ui-consistency/references/current-style.md`.

- [x] Audit live main pages, tabs, expanded sections and overlays at 1280/390px; distinguish actual variants and unavailable/authenticated states.
- [x] Expand and correct the app UI skill using observed styles and source owners.
- [x] Align Rewards gold/surfaces/raised tabs/cards; Portfolio metric/holdings surfaces; Wallet metrics/tabs/holdings with the shared main components.
- [x] Inspect populated local fixtures and built app previews at narrow and desktop widths, run focused existing browser regressions and CSS/build checks.
- [x] Commit, release through the existing Devnet workflow, and verify public frontend/service identity and rendered styles.

Preserve exact SOL amounts, missing/partial values, wallet/account scope, focus, lazy disclosures, IDs and event handlers. No transaction behavior changes. Live audit excluded admin sign-in/operations; connected financial states use existing local fixtures.

Verification: 17 browser regressions pass. Twelve populated component/viewport comparisons confirm shared card frames, radii and surfaces, gold summary values and raised tab selection. Built-app checks cover all three pages plus Profile at 390/1280px without page errors or horizontal overflow. CSS and source budgets, changed-module syntax and skill validation pass. Independent review reported no actionable CSS findings. CCE is unavailable, so indexing/savings checks could not run.

Released UI revision `6aa449a977012046a07b94a71337e292eec0922a` to funded.vip on Devnet. The public frontend matches the release image; app, price signer and three financial workers are healthy and aligned. Live browser checks verify main-style selection and no page overflow on Rewards, Portfolio and public Wallet at 390/1280px, plus gold Rewards headings/amounts. Mainnet services were unchanged. These are UI/release checks, not new on-chain financial acceptance.
