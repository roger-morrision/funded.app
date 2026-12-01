# Rewards runtime color correction

**Goal:** Preserve the requested gold metric, account and action colors after production runtime formatting and data updates.

**Root cause:** `mountMetricAccents` applied inline neutral text color after the stylesheet. Earlier Rewards fixtures did not mount this decorator or the metric-motion decorator. Refresh/account controls also had explicit neutral text rules.

- [x] Reproduce the populated metric regression with actual runtime decorators: expected gold `rgb(245, 196, 81)`, received white `rgb(243, 246, 250)`.
- [x] Add a scoped neutral-metric color token with the original global fallback; preserve unavailable and signed semantic roles.
- [x] Render the X handle in a safe text span; keep its surrounding explanation neutral. Apply gold to Account options, its menu action, and outlined Refresh/Retry.
- [x] Update the UI skill with runtime ownership, production mount order/roots, pseudo-element animation checks and populated account/action coverage.
- [x] Verify zero/tiny values, Refresh, animation and settled color, reduced motion, unavailable state, negative tone, expiry and an unrelated neutral metric. Full built app with read-only X fixture passes at 390/1280px.
- [x] Commit, release and verify the deployed build.

No claim, receipt, sign-out handler or transaction behavior changes. The production-build fixture intercepts account data locally and blocks server writes; it does not authenticate or submit transactions.

The remote single-approval Devnet release advanced during publication. It was merged without conflicts rather than overwritten. Combined validation passes: 18 browser regressions, 309 security cases (286 required), production build, full-runtime populated account fixture at 390/1280px, syntax and CSS/source budgets. Independent code and skill reviews completed. CCE is unavailable in this shell.

Released revision `0dd0c3132f6bfc933c73346a75ec3ce93ee8d442` to funded.vip on Devnet. Public frontend identity matches its image; app, price signer and three workers are healthy/aligned. Actual published assets pass the populated X-account fixture after refresh at 390/1280px: numeric values, handle, Account options and Refresh are gold. Fixture requests are read-only and do not authenticate a real user. Existing atomic-launch and automatic-release flags, all seven Mainnet containers and Mainnet public health were preserved. No new on-chain acceptance is claimed.
