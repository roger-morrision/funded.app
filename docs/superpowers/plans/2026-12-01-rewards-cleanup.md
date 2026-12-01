# Rewards UI cleanup implementation plan

**Goal:** Apply the seven improvements approved in the connected Rewards review.

**Architecture:** Retain the existing reward controllers, receipt verification, and claim flow. Use explicit wallet/account scopes, shared identity events, and compact presentation with progressive disclosure. Work in the current checkout alongside the existing signing-page changes.

**Tech stack:** Browser JavaScript modules, existing CSS variables, native details elements, Node tests and Playwright.

## Constraints

- Wallet receipts must never include X payments sent to another wallet.
- Missing amounts remain unavailable; never convert an unknown value to zero.
- Keep exact SOL amounts available and readable without wrapping mid-number.
- Preserve claim preparation, recipient review, and payment verification.
- Changes remain local; deployment is outside this request.

## Tasks

- [x] Add behavioral browser coverage for separate wallet/X totals, connected identity presentation, history disclosures, and responsive amounts; confirm failure before implementation.
- [x] Update `earnings-hub.js` and X claim views with scoped totals and account status. Keep sign-out in a compact account disclosure and remove stale sign-in copy.
- [x] Simplify reward rows and nested surfaces in `workspace/rewards.js`, `reward-experience-ui.js`, and rewards CSS. Keep discovery behind explicit links/disclosures.
- [x] Move advanced history filters and reward-status explanations into disclosures while preserving existing controls and events.
- [x] Verify connected, disconnected, unavailable, and wallet-change states; keyboard access; narrow and desktop layouts. Run focused tests, build and source-size checks.

## Review focus

- An X payout to a different wallet must stay scoped to the X account.
- Authentication expiry and failed refresh must not leave stale amounts or connected copy.
- Very small SOL values must retain precision and fit cards at 320px.
- Moving filter controls must preserve handlers, active chips, and reset behavior across viewport changes.
- Holder deep links must open their relevant disclosure without exposing a long directory by default.

## Verification

- Eight browser regressions pass, including 320/390/900/1280px layouts, keyboard disclosure, identity changes, exact amounts, incomplete totals, and public filters across viewport changes.
- Production build passed; 1,414 JavaScript files passed syntax checks. Source-size and CSS budgets passed.
- Independent code review reported no actionable findings. Desktop, mobile, and history previews inspected.
- CCE is unavailable in this shell, so index refresh and savings reporting could not run.
