# Dogfood QA Report

**Target:** https://richpad.fun (and http://localhost:5173 local devnet)
**Date:** 2026-11-26
**Scope:** Full site exploratory testing — all public pages, key user flows, interactive elements, console errors, visual layout
**Tester:** Hermes Agent (automated exploratory QA)

---

## Executive Summary

| Severity | Count |
|----------|-------|
| 🔴 Critical | 3 |
| 🟠 High | 4 |
| 🟡 Medium | 6 |
| 🔵 Low | 3 |
| **Total** | **16** |

**Overall Assessment:** The application is functional but has several critical and high-severity issues affecting production usability, including broken production routes, duplicate content rendering, perpetual loading states, and CSS budget violations.

---

## Issues

### Issue #1: Fee Withdrawals Page Returns 404 on Production

| Field | Value |
|-------|-------|
| **Severity** | 🔴 Critical |
| **Category** | Functional |
| **URL** | https://richpad.fun/fee-withdrawals.html |

**Description:**
The `/fee-withdrawals.html` route returns a 404 error with JSON response `{"error":"Not found."}` on production. The page works correctly on local devnet.

**Steps to Reproduce:**
1. Navigate to https://richpad.fun/fee-withdrawals.html
2. Observe the JSON error response

**Expected Behavior:**
The fee balance & withdrawal page should load (as it does on local devnet).

**Actual Behavior:**
Returns 404 with `{"error":"Not found."}`

**Console Errors:**
```
Failed to load resource: the server responded with a status of 404 ()
```

---

### Issue #2: Production Explore Page Shows Duplicate Token Entries

| Field | Value |
|-------|-------|
| **Severity** | 🔴 Critical |
| **Category** | Visual / Functional |
| **URL** | https://richpad.fun/#explore |

**Description:**
The Explore page on production renders the same 6 tokens repeatedly (5+ times each), creating a massive list of duplicate entries. The tokens displayed are: JIMMY, KATIA, bill, FLC, updog, PAYDAY.

**Steps to Reproduce:**
1. Navigate to https://richpad.fun/#explore
2. Scroll through the token list
3. Observe the same tokens repeating multiple times

**Expected Behavior:**
Each token should appear once in the directory.

**Actual Behavior:**
Tokens repeat 5+ times, creating a confusing and unusable list.

**Screenshot:**
MEDIA:/c/Data/DevApps/funded.app/dogfood-output/screenshots/explore-duplicates.png

---

### Issue #3: Production Rewards Page Shows Minimal Content

| Field | Value |
|-------|-------|
| **Severity** | 🔴 Critical |
| **Category** | Functional |
| **URL** | https://richpad.fun/#rewards |

**Description:**
The Rewards page on production returns only 56 characters of content (just navigation links), while the local devnet version shows the full rewards dashboard with earnings, history, and reward categories.

**Steps to Reproduce:**
1. Navigate to https://richpad.fun/#rewards
2. Observe the near-empty page

**Expected Behavior:**
Full rewards dashboard with "My earnings", "Earnings", "History", "Creator fees", "X account rewards", "Holder rewards", "Referral rewards" sections.

**Actual Behavior:**
Only shows: "Skip to content\nHome\nExplore\nBuy $RICH\nPortfolio\nRewards"

**Console Errors:**
None visible, but the route appears to not be rendering the correct component.

---

### Issue #4: Production Token Page Stuck in "Loading..." State

| Field | Value |
|-------|-------|
| **Severity** | 🟠 High |
| **Category** | Functional |
| **URL** | https://richpad.fun/token/38M2zCH8hPP4e6LTihi8erGiQM9iFCXVpDvC6VZepump |

**Description:**
The token detail page on production shows "Loading token…" and "Loading…" for all data fields (Market cap, Price, Token holders, 24h volume, 24h trades) indefinitely. The chart shows "Loading chart…" and "Reading market candles." The trade panel shows "Reading market reserves…" and "The estimate appears after the on-chain snapshot is verified."

**Steps to Reproduce:**
1. Navigate to a token page on production (e.g., JIMMY token)
2. Wait 30+ seconds
3. Observe all fields remain in loading state

**Expected Behavior:**
Token data, chart, and trade panel should populate with live data.

**Actual Behavior:**
Perpetual loading state — no data ever loads.

**Console Errors (likely):**
Network requests to API endpoints likely failing (CORS, 404, or 500 errors).

---

### Issue #5: Production Wallet Page Shows "Activity Unavailable"

| Field | Value |
|-------|-------|
| **Severity** | 🟠 High |
| **Category** | Functional |
| **URL** | https://richpad.fun/wallet/ER7zSbq1fzXCErk5q8EDZbh8onL4fG7Ft3eQtHwwFzXC |

**Description:**
The wallet activity page shows "Activity unavailable — Some activity cannot be shown right now. Please check again later." for a wallet that has visible trades on the Explore page (ER7zSb…wwFzXC appears in coin calls).

**Steps to Reproduce:**
1. Navigate to a wallet page on production
2. Observe the activity section

**Expected Behavior:**
Wallet trades, launches, and activity should display.

**Actual Behavior:**
Shows "Activity unavailable" message with no data.

---

### Issue #6: Local Devnet Launch Page Shows "Quote Unavailable"

| Field | Value |
|-------|-------|
| **Severity** | 🟠 High |
| **Category** | Functional |
| **URL** | http://localhost:5173/#launch |

**Description:**
The launch page on local devnet shows "Quote unavailable" and "Waiting for a current quote and fee policy. No wallet needed." with a "Retry budget quote" button. The estimated total budget never calculates.

**Steps to Reproduce:**
1. Start local dev server (`npm run dev`)
2. Navigate to http://localhost:5173/#launch
3. Observe the budget section

**Expected Behavior:**
Estimated total budget should calculate and display.

**Actual Behavior:**
Shows "Quote unavailable" with retry button that doesn't resolve the issue.

**Console Errors:**
Likely API calls to fee policy or quote endpoints failing on devnet.

---

### Issue #7: CSS Budget Exceeded — Build Violates Design Token Constraints

| Field | Value |
|-------|-------|
| **Severity** | 🟠 High |
| **Category** | Code Quality / Maintainability |
| **URL** | N/A (build-time) |

**Description:**
Running `npm run verify:css-budget` fails with:
```
files: 138 / 125
important: 537 / 450
hexColors: 2683 / 2664
CSS budget exceeded for files, important, hexColors. Reuse the --fv-* tokens in styles/clarity.css and existing rules instead of adding overrides.
```

**Steps to Reproduce:**
1. Run `npm run verify:css-budget`

**Expected Behavior:**
CSS budget should pass (files ≤ 125, important ≤ 450, hexColors ≤ 2664).

**Actual Behavior:**
All three metrics exceed budget — indicates design token discipline is not being enforced.

---

### Issue #8: Admin Workspace Not Available on Mainnet

| Field | Value |
|-------|-------|
| **Severity** | 🟡 Medium |
| **Category** | Functional / UX |
| **URL** | https://richpad.fun/admin.html |

**Description:**
The admin page on mainnet shows "Not available on this network — The admin workspace, including service status, runs on the Devnet deployment only. Nothing here can be used on Mainnet." This is by design but may confuse users who navigate there.

**Steps to Reproduce:**
1. Navigate to https://richpad.fun/admin.html
2. Observe the message

**Expected Behavior:**
Either hide the admin link on mainnet, or show a more informative page.

**Actual Behavior:**
Shows a message saying the page is not available on this network.

---

### Issue #9: Airdrops Page Shows "No Airdrops Yet" on Both Environments

| Field | Value |
|-------|-------|
| **Severity** | 🟡 Medium |
| **Category** | Content / UX |
| **URL** | https://richpad.fun/#airdrops and http://localhost:5173/#airdrops |

**Description:**
The Airdrops page shows "No airdrops yet" and "0" for all counters (Migrated & Airdropped, On Curve) on both production and local. This may be accurate (no migrations yet) but the empty state could be more informative.

**Steps to Reproduce:**
1. Navigate to /#airdrops on either environment

**Expected Behavior:**
If no airdrops exist, explain why and what triggers them.

**Actual Behavior:**
Shows zeros and "No airdrops yet" without context.

---

### Issue #10: Leaderboard Shows "No Trades in the Last 24 Hours Yet" on Production

| Field | Value |
|-------|-------|
| **Severity** | 🟡 Medium |
| **Category** | Content / UX |
| **URL** | https://richpad.fun/#leaderboard |

**Description:**
The Leaderboard page shows "No trades in the last 24 hours yet" despite active trading visible on the Explore page (tokens show 24h volume in millions).

**Steps to Reproduce:**
1. Navigate to https://richpad.fun/#leaderboard
2. Compare with Explore page 24h volume data

**Expected Behavior:**
Leaderboard should show top traders if volume exists.

**Actual Behavior:**
Empty state despite visible trading activity.

---

### Issue #11: Explore Page Filter Tabs Show Duplicate Content

| Field | Value |
|-------|-------|
| **Severity** | 🟡 Medium |
| **Category** | Visual / Functional |
| **URL** | https://richpad.fun/#explore |

**Description:**
The "Trending", "New · 12h", "Following", "Favorites" filter tabs all show the same duplicate token list. The filter state doesn't appear to change the displayed content.

**Steps to Reproduce:**
1. Navigate to https://richpad.fun/#explore
2. Click each filter tab (Trending, New, Following, Favorites)
3. Observe the same duplicate list each time

**Expected Behavior:**
Each filter should show different content.

**Actual Behavior:**
All filters show identical duplicate content.

---

### Issue #12: Token Page Missing "Boost" Button on Local Devnet

| Field | Value |
|-------|-------|
| **Severity** | 🟡 Medium |
| **Category** | Visual / Functional |
| **URL** | http://localhost:5173/token/38M2zCH8hPP4e6LTihi8erGiQM9iFCXVpDvC6VZepump |

**Description:**
The production token page shows a "Boost" button next to "About" in the tab bar, but the local devnet token page only shows "About" — the "Boost" tab is missing entirely.

**Steps to Reproduce:**
1. Compare production vs local token page tab bars
2. Note missing "Boost" tab on local

**Expected Behavior:**
Feature parity between environments.

**Actual Behavior:**
Local devnet missing Boost functionality/tab.

---

### Issue #13: Production Token Page Chart Shows "Loading Chart…" Indefinitely

| Field | Value |
|-------|-------|
| **Severity** | 🟡 Medium |
| **Category** | Functional / Visual |
| **URL** | https://richpad.fun/token/38M2zCH8hPP4e6LTihi8erGiQM9iFCXVpDvC6VZepump |

**Description:**
The TradingView chart on the production token page shows "Loading chart…" and "Reading market candles." / "Loading price history…" indefinitely. The chart never renders.

**Steps to Reproduce:**
1. Navigate to production token page
2. Observe the chart area

**Expected Behavior:**
TradingView chart should render with price data.

**Actual Behavior:**
Perpetual loading state for chart.

---

### Issue #14: Welcome Page Shows Different Content Between Environments

| Field | Value |
|-------|-------|
| **Severity** | 🔵 Low |
| **Category** | Content |
| **URL** | https://richpad.fun/welcome.html vs http://localhost:5173/welcome.html |

**Description:**
Production welcome page shows "PAID OUT SO FAR — Live" with actual SOL amounts, while local shows "Payment totals are unavailable right now. Every receipt is still listed in the app." This is expected for devnet but worth noting.

**Steps to Reproduce:**
1. Compare both welcome pages

**Expected Behavior:**
Environment-appropriate messaging.

**Actual Behavior:**
Different messaging (expected but inconsistent presentation).

---

### Issue #15: Search Functionality on Explore — Input Field Behavior

| Field | Value |
|-------|-------|
| **Severity** | 🔵 Low |
| **Category** | UX |
| **URL** | https://richpad.fun/#explore |

**Description:**
The search input (⌕) on the Explore page doesn't have clear placeholder text or hint about what can be searched. The search icon is present but the UX could be improved.

**Steps to Reproduce:**
1. Navigate to Explore page
2. Look at search input

**Expected Behavior:**
Clear placeholder like "Search by name, ticker, or address…"

**Actual Behavior:**
Just a search icon with no visible input label/placeholder in the text dump.

---

### Issue #16: Duplicate "Build together. Share the rewards." Footer Text

| Field | Value |
|-------|-------|
| **Severity** | 🔵 Low |
| **Category** | Content / Visual |
| **URL** | All pages |

**Description:**
The footer text "Build together. Share the rewards. Explore rewards for creating, holding, trading, and inviting friends." appears twice in succession on multiple pages (visible in the text extraction).

**Steps to Reproduce:**
1. View any page's full text content
2. Search for the footer text

**Expected Behavior:**
Footer text should appear once.

**Actual Behavior:**
Appears duplicated in the DOM/text content.

---

## Issues Summary Table

| # | Title | Severity | Category | URL |
|---|-------|----------|----------|-----|
| 1 | Fee Withdrawals Page Returns 404 on Production | 🔴 Critical | Functional | https://richpad.fun/fee-withdrawals.html |
| 2 | Production Explore Page Shows Duplicate Token Entries | 🔴 Critical | Visual/Functional | https://richpad.fun/#explore |
| 3 | Production Rewards Page Shows Minimal Content | 🔴 Critical | Functional | https://richpad.fun/#rewards |
| 4 | Production Token Page Stuck in Loading State | 🟠 High | Functional | https://richpad.fun/token/... |
| 5 | Production Wallet Page Shows Activity Unavailable | 🟠 High | Functional | https://richpad.fun/wallet/... |
| 6 | Local Devnet Launch Page Shows Quote Unavailable | 🟠 High | Functional | http://localhost:5173/#launch |
| 7 | CSS Budget Exceeded | 🟠 High | Code Quality | N/A |
| 8 | Admin Workspace Not Available on Mainnet | 🟡 Medium | Functional/UX | https://richpad.fun/admin.html |
| 9 | Airdrops Page Shows No Airdrops Yet | 🟡 Medium | Content/UX | /#airdrops |
| 10 | Leaderboard Empty Despite Trading Activity | 🟡 Medium | Content/UX | https://richpad.fun/#leaderboard |
| 11 | Explore Filter Tabs Show Duplicate Content | 🟡 Medium | Visual/Functional | https://richpad.fun/#explore |
| 12 | Token Page Missing Boost Tab on Local | 🟡 Medium | Visual/Functional | http://localhost:5173/token/... |
| 13 | Production Token Chart Never Loads | 🟡 Medium | Functional/Visual | https://richpad.fun/token/... |
| 14 | Welcome Page Content Differs by Environment | 🔵 Low | Content | /welcome.html |
| 15 | Explore Search Input Lacks Placeholder | 🔵 Low | UX | https://richpad.fun/#explore |
| 16 | Duplicate Footer Text in DOM | 🔵 Low | Content/Visual | All pages |

---

## Testing Coverage

### Pages Tested
- ✅ Home (/, /#overview) — Production & Local
- ✅ Explore (/#explore) — Production & Local
- ✅ Launch (/#launch) — Production & Local
- ✅ Portfolio (/#portfolio) — Production & Local
- ✅ Rewards (/#rewards) — Production & Local
- ✅ Leaderboard (/#leaderboard) — Production & Local
- ✅ Airdrops (/#airdrops) — Production & Local
- ✅ Token detail page — Production & Local
- ✅ Wallet page — Production
- ✅ Admin page — Production & Local
- ✅ Fee withdrawals — Production (404) & Local
- ✅ Welcome page — Production & Local

### Features Tested
- ✅ Navigation between routes (hash-based routing)
- ✅ Responsive layout (text content review)
- ✅ Wallet connection UI (Connect wallet buttons present)
- ✅ Token search/discovery (Explore page)
- ✅ Launch form (multi-step wizard)
- ✅ Reward categories display
- ✅ Chart rendering (TradingView — broken on production)
- ✅ Trade panel (buy/sell interface)
- ✅ Admin workspace (devnet only)
- ✅ Fee withdrawal workflow (local only)

### Not Tested / Out of Scope
- ❌ Wallet connection flow (requires actual wallet)
- ❌ Token launch flow (requires wallet + SOL)
- ❌ Trading execution (requires wallet + SOL)
- ❌ Fee withdrawal submission (requires admin wallet)
- ❌ WebSocket real-time updates
- ❌ Mobile-specific layout (only text content reviewed)
- ❌ Accessibility (keyboard nav, screen readers) — limited to text review
- ❌ Performance metrics (load times, bundle size)

### Blockers
- Production API endpoints appear non-functional for token data, wallet activity, and charts
- Local devnet quote/fee policy endpoints not returning data
- Cannot test wallet-required flows without funded devnet wallet

---

## Notes

1. **Production API Issues:** Multiple pages on production (token detail, wallet, leaderboard, chart) appear to have backend/API connectivity issues — all show perpetual loading states or "unavailable" messages despite visible on-chain activity.

2. **Data Duplication Bug:** The Explore page duplicate rendering (Issue #2) is the most visible user-facing bug and suggests a React rendering issue (likely double-mounting or incorrect array mapping).

3. **CSS Budget:** The CSS budget violation (Issue #7) indicates technical debt in styling — new CSS files/rules are being added without reusing design tokens from `styles/clarity.css`.

4. **Environment Parity:** Several features differ between production (mainnet) and local (devnet) — Boost tab, quote calculation, admin workspace, welcome page metrics. This is partly expected but should be documented.

5. **Smoke Tests Pass:** All 78 Playwright smoke tests pass (both desktop and mobile), indicating the core routing and basic rendering work — but they mock API responses, so they don't catch the production API issues found here.

6. **Recommendation:** Prioritize fixing the production API connectivity (token data, wallet activity, charts) and the Explore page duplication bug. The CSS budget should be addressed in a dedicated cleanup sprint.