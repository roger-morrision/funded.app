---
name: funded-ui-consistency
description: Use when creating, changing, or reviewing UI in the funded.app / richpad.fun repository, including page sections, tabs, dashboard metrics, token cards, lists, wallet views, Rewards, colors, spacing, or responsive states.
---

# Funded UI Consistency

Keep the app's approved gold hierarchy and framed token surfaces consistent across routes and tabs. Existing CSS contains conflicting older designs; copying the nearest rule is not evidence that it matches the current design.

Apply only inside this application. Resolve repository paths from the root containing `src/app/page-routes.js` and `styles/clarity.css`. A request for one page does not authorize repainting unrelated pages, signing transactions, or deploying.

Read [the audited current style reference](references/current-style.md) when matching a page/component family, choosing a canonical example, or changing shared styles. It records the live desktop/mobile inventory, source owners, intentional variants and verification gaps.

## Approved visual contract

| Role | Use |
| --- | --- |
| Page/section headings, key balance and reward metrics, payout amounts, important links | Use the owning gold role: main `--calm-headline` / `--calm-link`, or the page alias such as `--reward-accent`. Do not turn these all white during a cleanup or add arbitrary shades. |
| Main action button | Existing `--fv-accent` fill and dark readable text. Keep secondary actions outlined. |
| Body text and ordinary values | `--fv-text`; descriptions and secondary labels use `--fv-text-muted` / `--fv-text-subtle`. Avoid coloring every word gold. |
| Gains, buys, success / losses, sells, errors | Preserve `--fv-success` / `--fv-danger` and their existing meaning. Gold does not replace directional or error colors. |
| Token card or individual payout card | Visible 1px frame and matching shared surface. Standard panels usually use `--ds-radius` (8px); the compact token family resolves `--token-card-radius` to 10px. Match the actual owning component and preserve logo, identity, amount and action alignment. |
| Tabs and selection | Match the component family: main data-page tabs are neutral raised with light text; Rewards/Wallet have had gold variants. Use the main raised family when aligning those pages to Home/Explore. Mobile route selection remains gold; semantic chart/trade states stay distinct. |
| Rewards account and actions | The X handle, Account options summary, account-menu action text, and Refresh/Retry labels use the Rewards gold role. The surrounding connection explanation stays body text. Keep Refresh outlined; do not make gold text unreadable on a filled amber button. |
| X identity on any page or overlay | Use the shared `.x-handle` role: `--calm-headline` gold, UI font, weight 600, original casing and context size. Every displayed known handle links to its validated `https://x.com/username` profile in a new tab with `noopener noreferrer`, an underline and visible keyboard focus. Render with `src/features/shared/x-handles.js`; reuse an existing profile anchor rather than nesting anchors. Creator-page/card navigation remains a separate action. Inline desktop links keep the compact text scale; touch layouts have 44px targets. This includes connected accounts, creator directory/profile/settings, creator search results, token fee/payout cards, Explore leaders, analytics, receipts, launch previews/results, consent labels and account preference messages. Surrounding prose stays in its own role. Editable handle fields remain inputs in the same gold; preserve native prompts and exact signed/serialized text. Never guess from arbitrary @ text, emails, wallet mentions or user content. |
| Dense token list | Match the existing list variant: one visible outer frame with row separators, or individually framed rows. Do not leave token/payment entries floating without a visible boundary. |
| Typography | UI font for labels; `--fv-font-data` and tabular numerals for amounts. Preserve exact displayed SOL precision. |
| Spacing and interaction | Reuse `--fv-space-*` and existing component spacing. New or touched actions use 44px targets. Retain a documented shared compact desktop variant only with a usable 44px touch layout. Preserve keyboard focus and visible selected states. |

Unknown amounts remain unavailable, and partial coverage stays explicit. Do not convert missing values to zero, mix receiving wallets or X-account scopes, or recolor an unavailable state to imply success.

Do not wrap numbers mid-value with `overflow-wrap:anywhere`, truncate an exact amount, or hide a unit to fit a phone. Reflow the row, reduce the data font within the readable existing scale, or stack the amount. An exceptional value that still cannot fit may scroll inside its own labelled amount field, with the full value accessible; never introduce page-wide overflow or an ellipsis instead of the amount.

The current Rewards page (`#rewards`) is the approved reference for gold dashboard/payout values and individually bordered payment cards. Home/Explore are the main layout/control references. Preserve the gold-number requirement while matching the main app's token frames, type, spacing and raised tabs. The visual contract and the latest user-approved alignment take precedence over conflicting old CSS comments.

## Find the owning component and final styles

Read only the relevant sources:

- Tokens: `styles/clarity.css`; shared component dimensions: `styles/design-system.css`.
- Gold workspace tokens and shared surfaces: `styles/pages/clean-pages.css`.
- Global cascade overrides: `styles/calm-ui.css`, `styles/consistency.css`, `styles/pages/workspace-polish.css`, and the stylesheet order in `index.html`.
- Grid token cards: `styles/home/token-cards.css` and the current Home/Explore card renderer. Portfolio/favorite cards: `styles/experience/token-cards.css`.
- Rewards: `styles/pages/rewards-workspace.css`, `src/features/workspace/rewards.js`, and `src/features/rewards/`.
- Runtime metric colors/animation: `src/features/experience/metric-accents.js`, `metric-selectors.js`, `metric-motion.js` and `metric-motion.css`. The formatter sets inline colors after CSS loads. Components opt into a different neutral-value role through `--metric-neutral-color`; missing values and signed changes retain muted/danger/success roles. This opt-in affects only matched neutral figures: explicit selector and label roles (market cap, holders, volume, burn, etc.) still take precedence. Inspect `data-metric-accent` when a number has an unexpected color. Scope the opt-in to intended key metrics and check ordinary secondary quantities separately.
- Portfolio/Wallet: `portfolio-dashboard.css`, `styles/pages/wallet-profile.css`, and `src/features/portfolio/`.
- Route inventory and public aliases: `src/app/page-routes.js`; also include dynamic token and public wallet routes when affected.

Prefer the existing component renderer and shared tokens over a parallel card design or page-specific colors. Scope a local correction to its owner. For a shared change, check its consumers on other pages before editing the shared rule.

Some later rules use `#main-content#main-content` or important declarations. Check computed styles in the actual built app; a gold declaration in an earlier stylesheet can still render white. Fix the responsible rule or scoped token rather than accumulating important declarations. Preserve the CSS budget.

Verify after the runtime decorators mount and after an actual data refresh or identity update, not only after static markup renders. During count animation the visible number can be a `::after` pseudo-element using `--metric-motion-color`; checking only the parent's color misses it. A source fixture must mount the same decorators in production order (`mountMetricAccents` before `mountMetricMotion`), on equivalent roots and with the final CSS cascade. Start with a populated value, change to a compatible value in view, wait for `data-metric-frame`, check the pseudo-element color, then verify the settled element after that attribute disappears. Check reduced-motion behavior separately. Do not use missing/sign-in placeholder values as evidence that populated metric colors are correct.

## Verify the rendered contract

For each affected component, compare it with the same component on at least one established page at the same viewport. For shared CSS, use the route inventory to inspect every affected page and its relevant tabs/sections, including the expanded state. Do not claim app-wide consistency from one Rewards screenshot.

Check at 320, 390, 900 and 1280px as appropriate to the changed layout:

- Computed foreground colors of headings, metric/payout numbers, active tabs and semantic statuses; card border width/color/style, surface and radius.
- Account handles, Refresh/Retry actions and collapsed/expanded dropdown labels after identity refresh. Verify zero and tiny populated amounts, unavailable values, and animated updates; check the visible pseudo-element while animation runs.
- For shared X identity changes, exercise real renderers in both main-content and overlay contexts, plus changed identities after refresh. Check original text/casing, escaping, valid profile destinations and unchanged signed/serialized content. Verify actual link opening, safe new-tab attributes, keyboard focus, mobile targets and the separate creator-card/search destination; never nest anchors or let an overlay intercept the handle. Confirm incomplete handle matches and unrelated @ text remain untouched. Include creator search and creator routes alongside Rewards; a Rewards-only screenshot is insufficient.
- Search results with independent creator-page and X-profile actions use the normal search field and semantic results list with native tabbable links. Keep input-only Arrow/Enter shortcuts, visible highlighting and live selection announcements. Do not place multiple links inside a listbox option, which flattens their accessible semantics.
- Grid/list variants, long token names, missing artwork, large values and tiny SOL amounts. The last card must retain its full frame when cards are individually bordered.
- Connected/disconnected, loaded/loading, empty/unavailable and wallet/account change states. Keep uncertainty and receipt/claim status visible.
- Mouse and keyboard access to token links, copy/Explorer actions, filters, disclosures and tabs. Preserve existing DOM IDs, listeners, focus, deep links and lazy-mounted controls.
- No page overflow, inaccessible amounts or obscured focus at narrow widths. Recheck at increased text size when typography changes.

Run the focused existing browser regressions for the affected flow, then `node scripts/verify-css-budget.mjs` and the production build for source changes. Use `node node_modules/vite/bin/vite.js build` if the shell lacks npm. Broaden checks when behavior or shared consumers changed; do not create tests that only match CSS source wording.

Report which pages/states were actually checked and any remaining gaps. Show a useful preview for visual changes. Keep commits and deployment within the user's requested scope.
