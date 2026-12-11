# Devnet claim status and launch prompts — 11 December 2026

## Retained X approval

An exact receiving-wallet and mint-bound Devnet claim can now report **Saved approval needs review** when fresh native observations show that its retained wallet-only approval is not currently valid for submission. The diagnostic requires the saved immutable intent and wallet signature to verify, no authority-signing marker or full original, the intended genesis, fresh finalized/confirmed observations, both commitments reporting invalidity, and unchanged whole attempts after the reads. Unknown, stale, contradictory or changed observations remain ordinary original-only pending. Mainnet does not use this diagnostic.

The response exposes only a finite public status. The client validates its receiving-wallet and mint scope on both successful pending responses and HTTP errors. It preserves verified spent-fee information without inventing coverage or a positive net amount. Frozen errors are not mutated. This status keeps a manual check of the same original available and omits the misleading suggestion that the unusable wallet-only approval may still finish on the server.

No approval is replaced, renewed, signed or sent by this change. The owner's retained three-credit funding approval for wallet `2a2zynxTwG9cjSV3ubiw5iCfr2fu9e1qC7rVYDxUBnHK` and mint `BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB` remains subject to the [separate renewal proposal](evidence/devnet-expired-x-approval-renewal-proposal-2026-12-11.json). The earlier historical evidence and this current-validity diagnostic are separate observations; a negative validity response alone does not establish a historical expiry time or cause.

## Ignore draft

The Launch page's **Finish your launch** reminder now offers **Ignore draft**. The local preference is scoped to the cluster, payer, journal identity and exact revision. It hides only that reminder. The journal, uncertain transaction, developer-buy warning and original receipt remain available in Portfolio and Recovery Inbox. A later journal revision resurfaces the reminder. Corrupt or unwritable preferences leave the reminder visible, and the action is disabled while registration recovery is running.

## Call popup after buys

The **Don't ask after every buy** checkbox and opt-out behavior are removed. A legacy saved opt-out is ignored. **Not now** and Escape dismiss the current popup; a later eligible verified buy can show it again. Posting still requires **Call now**. Existing verified-receipt, wallet, once-per-receipt and navigation guards remain. Main's purchase-signature attribution has been preserved during integration.

## Verification and boundaries

Before integrating the concurrently updated main branch, the focused suite passed **55/55**, the root suite **1,374/1,374**, and the security inventory **1,480/1,480**, including **1,416/1,416 required cases**, with no failures or skips. The production build, CSS budget and source-size checks passed. These counts overlap and are not added together. A timing-dependent cross-process lock fixture was synchronized using a parent release after the second outer acquisition attempt and a minimum hold time; original-wire equality, one mutator entry and zero-sign/send assertions remain unchanged. Independent review and all four focused lock cases passed.

Rendered fixtures checked claim pending/review states at 320, 390, 900 and 1280px; the launch reminder at 390 and 1280px; and the repeated call prompt at 320, 390 and 1280px. Checked states retain visible frames, readable status roles, keyboard access, 44px actions and no page overflow. These are controlled renderer tests, not evidence of a new owner purchase or paid claim.

Final integration, CI and deployment evidence is recorded separately. Merging source into main does not activate Mainnet. The 17 original Daily payouts remain closed and must not be repeated.

Integration with main exposed its newly registered `purchaseCalls` PostgreSQL bucket missing from initial/normalized state. This caused three existing persistence cases to fail with `Object.entries(undefined)` during unrelated whole-ledger updates. The fix initializes and normalizes that bucket without changing lock or mutation rules. Two new regressions cover retained purchase attribution and financial originals through whole-ledger reload/update, and absent/null/legacy bucket migration. The focused persistence run passed **23/23**; the integrated purchase/prompt browser and indexing run passed **12/12**. The purchase reader, routes, renderer and new ledger cases are now explicit required security inventory entries.
