# Local audit fixes

**Goal:** Resolve the confirmed local startup, proxy, invalid-seed and UI failures while preserving existing changes.

**Contract:** Keep the pinned program identity and all transaction checks. Use the existing approved button colors and responsive shell. Preserve valid records and back up local configuration/data before repair.

**Approach:** Repair the stale local configuration after a finalized read verifies the pin. Reject invalid mint addresses at public directory/discovery boundaries. Correct the owning CSS rules instead of adding overrides. Keep the existing build split and name its callback; use the already bundled service-fee import.

- [x] Reproduce the existing configuration failure and verify finalized program bytes against the pin.
- [x] Add failing public-directory and rendered UI regressions for seed filtering, button contrast and header bounds.
- [x] Exclude invalid mint records before public pagination; preserve valid addresses and storage.
- [x] Exclude filled primary actions from text-link recoloring; allow the mobile header row to grow.
- [x] Name the bundler group, remove the ineffective dynamic import, and ignore nested worktrees.
- [x] Back up and repair ignored local configuration and seed data, then verify API delivery.
- [x] Run focused regressions, security tests, source/CSS budgets and production build.
- [x] Verify actual rendered affected routes at 320, 390, 900 and 1280px and review the final diff.

**Validation limits:** Public RPC availability is external. Empty or unavailable data must remain explicit; never substitute made-up financial data. No deployment, wallet transaction or signature is part of this repair.

**Results:** Default security inventory: 1,102 passed, including all 1,059 required cases. Security-folder plus focused regressions: 487 passed. Related referral/scrolling regressions: 11 passed. Final focused regressions: 11 passed. Production build and source/CSS budgets passed; both previously reported build warnings are gone. The final rendered check covered Home, Explore, Calls, Portfolio and Rewards at all four widths (20 states), including the configured local Devnet wallet/Buy RICH controls. Header bounds, 44px mobile targets and page overflow checks passed. An independent scoped review found no remaining actionable issues. Mainnet registry pagination was kept unchanged.

**Local-only repair:** Ignored configuration backups and 10 invalid demo launches were retained under `.secrets/local-audit-fix-20261210/`. The stale local program hash now matches verified finalized program bytes; the same-origin proxy returns JSON. The local API was started in API-only mode for verification. Public Devnet RPC still returns 429 under demand; `/api/service-fees` can consequently return 503 and its direct dependency read timed out. No provider credential or financial authorization was changed. CCE is unavailable in this shell, so indexing/savings could not run.
