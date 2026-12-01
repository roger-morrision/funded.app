# X handle consistency implementation plan

**Goal:** Render known X identities in the same gold style across app pages, sections and overlays.

**Architecture:** A shared safe renderer wraps explicitly supplied valid handles. A shared CSS role uses the existing gold token and preserves surrounding body copy, links and exact text. No global guessing from arbitrary @ text.

**Tech stack:** JavaScript DOM/template renderers, existing CSS cascade, Node and Playwright.

**Spec:** User request: all X handles share a nonwhite style; `.agents/skills/funded-ui-consistency/SKILL.md` supplies the approved gold role.

- [x] Add a failing browser regression for a populated token fee-route handle.
- [x] Add the shared renderer and migrate Rewards, creator pages/search, fee cards, analytics/receipts, launch preview/results and account preference messages. Preserve native prompts and serialized/signed content.
- [x] Verify computed gold after render/refresh at narrow and desktop sizes, escaping, identity changes, links and unchanged text. Run affected existing tests, CSS budget and build.
- [x] Update the UI skill/reference, review the diff and integrate the verified changes.

Verification: 27 focused browser tests, 377 security tests, CSS/source budgets and production build passed. Populated built-app Rewards runtime checked at 390/1280px after refresh; creator/search checked at 390/1280px; card/receipt contexts at 320/390/900/1280px. Signing statement text equality is covered. Review found no blockers. CCE is unavailable in this environment.
