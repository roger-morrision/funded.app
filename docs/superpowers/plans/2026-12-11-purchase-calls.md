# Per-purchase calls implementation plan

> Execute inline with superpowers:executing-plans; verify each task with a failing then passing regression.

**Goal:** Three buys by one wallet retain three distinct receipts, SOL amounts and entry market caps without duplicate chat rows.

**Architecture:** Carry only the buy signature through the existing authenticated composer. Verify amounts and entry reserves on the server using finalized wallet trade decoding; persist the immutable purchase snapshot. Keep live market cap separate. Never use wallet-wide purchases as the amount for one call.

**Tech stack:** Existing JavaScript controllers, Solana receipt decoders, Node tests and Playwright.

**Spec:** User report and Screenshot_4.png in this chat.

**Constraints:** Preserve unrelated working changes. No signing or deployment. User subsequently authorized merging to main and removing obsolete PR/worktree/branch. Unknown historical purchase amounts stay unavailable. Preserve SOL precision, shared tokens and responsive framed cards.

## Task 1: Receipt identity and retry handling
- [x] Add failing route regressions for identical text with distinct purchase signatures, retries, and unavailable proof.
- [x] Verify finalized purchase receipts server-side, store purchase snapshots, bypass the generic call cooldown only for unique verified receipts, and return snapshots in feeds.
- [x] Run focused route and receipt regressions, including durable deduplication after pruning and feed write recovery.

## Task 2: Composer and rendering
- [x] Add failing browser regressions for receipt handoff, duplicate responses, and distinct purchase displays.
- [x] Pass the receipt through both buy prompts and navigation; retain it through retries and prevent repeated message IDs in the local list.
- [x] Share purchase figures across token chat, Calls and Home: Bought SOL, Entry MC, Now MC. Keep legacy amounts unavailable.
- [x] Run browser checks at 320, 390, 900 and 1280px with populated values and runtime decorators.

## Task 3: Verification
- [x] Review affected flows and edge cases, run CSS budget and production build.
- [x] Attempt local index refresh: CodeGraph and CCE are unavailable on PATH and no matching tools are exposed. `cce index` and `cce savings` cannot run.

Verification uses local populated fixtures and finalized-receipt tests; no live purchase or PostgreSQL instance was exercised. Older calls cannot recover their purchase amount without an attached receipt. Unsupported reserve prices remain unavailable and have no performance multiple.
