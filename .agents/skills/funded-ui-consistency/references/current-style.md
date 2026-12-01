# Current app style reference

Observed on funded.vip (Devnet), 1 December 2026, UI revision `bfc5938e`. This is a style inventory, not proof of transactions or an instruction to reproduce every legacy inconsistency. The user subsequently requested Rewards, Portfolio and Wallet alignment with the main Home/Explore style.

## Coverage and evidence limits

Live inspection covered 24 public pages at 1280px and 390px: Home, Explore, Top 100, Create, paid listing, Calls, Rewards, Portfolio, Favorites, Referrals, Leaderboard, Airdrops, $RICH, Buybacks, fee distribution, Bonuses, Agency, Docs, Profile, Privacy, Analytics, public Wallet, token detail and Creators. The first 23 pages yielded 136 default/tab/expanded states across both sizes. Additional inspection covered Explore table mode and filters, header search, wallet-choice UI, and Help at both sizes. Mobile Help was opened through its menu entry; the floating desktop trigger is intentionally hidden there. Its 346px-wide dialog rendered within the 390px viewport with an 8px radius, 1px frame and no page overflow.

The legacy Status route redirects to an admin sign-in location; admin operations were not inspected. No wallet was connected and no transaction, purchase, payout, follow, report or post was submitted. Empty/loading or disconnected records do not establish the appearance of populated financial data. Authenticated X payment cards and connected Portfolio holdings were separately inspected with existing local browser fixtures, not a live signed-in account. The earlier regression suite covers 320/900px; those sizes were not a full live route audit.

Raw local screenshots/computed-style records were saved in `tmp/ui-style-audit-20261201/`; they are optional working evidence and are not required to use this reference.

## Color roles and effective tokens

| Role | Observed main style | Owner / use |
| --- | --- | --- |
| App canvas | `--fv-bg`, #0b0d1a | `styles/clarity.css`; dark navy, not pure black. |
| Base / raised surface | `--fv-surface` #121a26 / `--fv-surface-raised` #182233 | Shared controls and containers. Workspace panels often resolve to `--cp-surface` #121b2e. |
| General heading and link gold | `--calm-headline` / `--calm-link`, #f5c451 | Effective global rules in `styles/calm-ui.css`; page-specific aliases should inherit the established role. |
| Warm workspace gold | `--cp-accent`, #ffc46b | Existing workspace variant. Rewards initially aliased its headings/values to this; use main gold for the requested alignment rather than adding another shade. |
| Primary action amber | `--fv-accent`, #f4a340, with dark text | Filled main action. Distinct from heading/number gold. Secondary actions use outlines or raised surfaces. |
| Main / muted / subtle text | `--fv-text` #f3f6fa / `--fv-text-muted` #a8b2bc / `--fv-text-subtle` #77869b | Some inherited panels render warm white #f6f2e9 or #e9edf5. Preserve semantic roles rather than replacing all text with gold. |
| Direction and feedback | `--fv-success` #73e8c3 / `--fv-danger` #f78989 | Buy/sell, gains/losses, success/errors. Chart/call widgets also have existing green/red variants; retain their meaning. |
| Lines | `--fv-border` #29323a, `--cp-line` #26344b, `--cp-line-strong` #34465f | Panel families vary; match the owning shared component. |
| Compact token card frame | `--token-card-border` #2b374b, surface #111a29 | Body-scoped tokens in `compact-token-cards.css` override root values. |

Resolve tokens on the actual component, not just `:root`. For example `--ds-radius` is 8px, but the body-scoped compact token family resolves `--token-card-radius` to 10px. Source comments saying a file is loaded last are not reliable; inspect `index.html`, imported CSS and computed styles.

## Typography, density and containers

- Manrope is the primary UI font with system fallbacks. Normal body text is about 14px / 1.6. Labels and secondary text typically use 12px; metadata can use 10–11px. Mobile text-entry fields use 16px to avoid browser zoom.
- Main page headings are gold, usually about 26–30px; Home has its own responsive hero scale. Common section titles are 16–19px. Labels use sentence case, normal letter spacing and UI type; small network/package badges retain their compact formatting.
- DM Mono is the data font. Use tabular numerals for balances, exact SOL amounts, addresses and table numbers. Some existing heading-based values inherit Manrope; that is observed legacy behavior, not a reason to use display headings for every numeric cell.
- Spacing tokens form a 4/8/12/16/24/32px scale. Standard panel padding is around 16px; compact token cards use 10px, with 10–12px internal gaps. Preserve component-specific 12–16px padding rather than nesting padded panels repeatedly.
- The desktop sidebar is a fixed content boundary; page content starts on a shared left edge. On phones, top actions and the bottom Home/Explore/Create/Portfolio/Rewards navigation persist. Content and keyboard focus need clearance below that bottom bar.

## Component families

| Family | Current presentation and behavior | Sources to read |
| --- | --- | --- |
| Discovery token grid | Compact framed navy cards; body token radius 10px; square token media, usually 56px with 8px artwork corners; ticker/name, metadata, copied contract, market figures and action strip have stable alignment. Artwork is contained rather than cropped arbitrarily. | `compact-token-cards.css`, `styles/home/token-cards.css`, `src/features/home/launch-card-view.js` |
| Saved / created / reward directory cards | Reuse compact token surfaces and frames; grid/list variants differ in density. Do not introduce another logo/name/action ordering. Some Airdrops rules resolve the final radius to 8px. | `styles/experience/compact-card-variants.css`, `styles/experience/token-cards.css`, `saved-token-list.css` |
| Holdings / payout rows | Compact identity on the left; numeric value and quantity aligned on the right; small metadata underneath. A framed row or framed list with internal separators is appropriate. Individual payment cards retain all four borders, including the last card. | `portfolio-dashboard.css`, `styles/pages/wallet-profile.css`, `styles/pages/rewards-workspace.css` |
| Standard panels | 1px muted frame, navy surface, usually 8px corners. Token detail groups header/stat/about areas inside one surface; avoid adding a new box around every label. | `styles/design-system.css`, `styles/pages/clean-pages.css`, `styles/coin/` |
| Community post / call card | 8px framed raised card; author and avatar, message, inline token capsule and reaction actions. The inline capsule and avatar intentionally remain round. Conviction can tint its frame. | `styles/pages/call-cards.css` |
| Main tabs / segmented filters | Explore/Portfolio selected items use white text on raised #182233 with #3b4a60 frame. Unselected items are muted/transparent. Radius is 6px or 8px by owner. Selected time windows may use amber text. | `styles/calm-ui.css`, `styles/design-system.css`, `styles/pages/workspace-polish.css` |
| Historical Rewards / Wallet tab variants | Before alignment, Rewards used gold underlines/transparent fill; Wallet used gold selected text on a framed navy tab. These are documented differences, not a command to force every app tab gold. The new alignment request chooses the main raised-tab family. | Rewards stylesheet; `styles/touch-targets.css` wallet tab rules |
| Actions | Standard primary amber filled, secondary raised/outlined; 8px corners and 44px target. Compact chart/window controls currently have 29–32px desktop heights; wallet tabs were 40px. Do not claim all existing controls are 44px. Preserve a documented compact desktop variant and provide usable touch sizing when modifying it. | `styles/design-system.css`, `styles/consistency.css`, `styles/touch-targets.css` |
| Token actions | Favorite star is gold only when selected; inactive star/share actions are neutral. Keep copy, share, boost and Explorer meanings distinct. Inline token links are not primary purchase buttons. | `token-card-controls.css`, `token-card-consistency.css`, `styles/calm-ui.css` |
| Forms | Clear label above control, dark inset fill, muted 1px border, strong visible focus. Shared controls are 44px; many search/filter inputs have 10px corners, other fields 6/8px. Some trade/buyback fields still have 2px corners; record that as existing drift, not the new default. Checkbox/radio marks stay native and compact. | `styles/touch-targets.css`, `styles/consistency.css`, `styles/pages/theme.css`, form owner |
| Disclosures | Native keyboard-accessible summaries around 44–49px; explanatory content is collapsed by default. Grouped earnings/metrics rows can share an outer frame with separators. Open requested deep links or explicit report intent; do not reset an open user's section during refresh. | `src/features/workspace/dom.js`, `profile-layout.js`, Rewards/Wallet styles |
| Rewards account / refresh controls | Gold X handle, Account options text/marker, account-menu actions, and outlined Refresh/Retry label. Keep the “Connected as” prefix and explanatory status text neutral. Preserve the sign-out handler and clear the handle on expiry. | `src/features/rewards/x-claim-controller.js`, `x-account-view.js`, Rewards stylesheet |
| Tables and histories | Muted sentence-case headers, row separators, aligned numeric columns. Wide tables scroll inside a labelled container; token identity can stay pinned. Mobile layouts use compact rows or controlled table scrolling, not page overflow. | `styles/home/token-cards.css`, `styles/pages/explore-table.css`, `payment-history.css` |
| Chart and trade panel | Dark single framed panel, neutral compact chart controls, legible legend/readout, muted source/coverage note. Buy/sell sides retain green/red; prices with tiny-value notation retain accessible exact meaning. Never restyle transaction state as a decorative badge. | `styles/coin/`, `src/features/coin/chart-view.js`, `src/features/workspace/token-page.js` |
| Badges / status chips | Compact muted neutral surfaces; paid/processing/holder/package and direction badges retain distinct meanings. Pills/circular avatars are deliberate exceptions to card corners. Do not flatten verified, pending and unavailable into the same gold treatment. | `styles/calm-ui.css`, `claim-flow.css`, `styles/pages/call-cards.css` |
| Search / Help / wallet-choice overlays | Dark framed 8px dialog surfaces, separated header, clear close action, backdrop and constrained scrolling. Search has a framed input and separated results; Help has topic choices. Wallet selection is a connection boundary, not an invitation to connect during a visual review. | `styles/pages/theme.css`, `src/features/workspace/navigation.js`, `index.html` dialog markup |
| Navigation | Desktop selected route is light text on raised neutral with a light edge; section labels are subdued. Sidebar icons have existing role colors. Mobile selected icons/labels use gold with an outlined raised item. Keep route state distinguishable from data-filter selection. | `styles/calm-ui.css`, `styles/touch-targets.css`, workspace navigation source |

## Known differences to handle deliberately

Do not blindly duplicate old Rewards white metrics/borderless payments; the user explicitly rejected them. Conversely, do not replace every neutral selected tab, chip or body value with gold. Use the matching family above. Keep the local gold-number requirement for key Rewards and wallet/portfolio balance summaries while aligning framing, type and controls with the main app.

Live Home/Explore initially showed loading and later populated token activity; first-paint screenshots alone miss these styles. A source-only rule or a root token is not a rendered reference. For changed card layouts inspect a populated fixture and its final-item border as well as the live empty/loading state. Revisit this inventory when the user approves a new design; update the source-owner mapping instead of appending another universal override.

Metric colors also have a runtime owner: `metric-accents.js` writes inline colors on known numeric selectors, and `metric-motion.js` may show the value in a CSS pseudo-element during animation. Rewards defines `--metric-neutral-color` as its gold accent so plain populated values remain gold after those decorators run. Unavailable values stay muted and signed changes preserve red/green. Inspect populated zero/tiny values after refresh with both modules mounted; static CSS screenshots or an unauthenticated “—” do not establish this behavior.

## Approved alignment following this audit

Known X identities use the shared `src/features/shared/x-handles.js` renderer and `.x-handle` role in `styles/calm-ui.css`: main gold, UI font, weight 600, inherited size and original casing. Owners include Rewards identity/card renderers, creator support pages, workspace creator search, Home fee routes, Explore payout leaders, coin fee details, analytics and payment receipts, launch previews/results, account preference messages and the separate trade-sharing consent label. Preserve wallet links, native prompts and exact signed/copy/export text; these are not targets for global @-text rewriting.

Displayed handles are now profile hyperlinks, with underline, visible focus, safe new-tab attributes and 44px touch targets. Already-linked profile labels retain one anchor. Creator directory cards use separate creator-page and X-profile links; creator search keeps its creator-page keyboard destination while its handle opens X. Editable inputs and serialized data stay plain text.

Rewards, Portfolio and public Wallet now reuse the main gold role for key summaries, raised neutral selected tabs, 8px standard panel surfaces, and the 10px compact token-card frame/surface tokens for populated payout/holdings rows. Gold amounts remain distinct from secondary quantities and body copy. Rewards summary amounts use numeric markup rather than a heading element so both totals retain the same data font and scale. Wallet holdings do not add a second padded empty panel around individually framed rows. Their existing compact structure, wallet/account scopes and claim controls are preserved.
