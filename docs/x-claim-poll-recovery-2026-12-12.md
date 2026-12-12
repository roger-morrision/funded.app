# Bk X reward claim recovery — 12 December 2026

funded.vip now runs `3ce2a0f518b7d7109d651824b057e16d320eef88`, based on the newer claim-status release `5748722a473163dc806af34b0ca8d91936617f32`. The owner reported the duplicate-approval pending message for `BkLnJSsxPGhmbuXhKwtqhQ1C9Chwcp3Abe6hanRgWjuB` and requested a fix so they could claim.

The error was reproduced when a slow signed phase was polled without its approval job identity, returning the earlier approval and triggering the duplicate guard. The newer predecessor fixes this with an authenticated `/status` request carrying the receiving wallet and approval ID. This release preserves that implementation and adds a regression through the real HTTP outer and inner claim routes.

The owner's first renewed approval had also expired. A read-only Devnet observation found its actual wallet-signed blockhash invalid at both finalized and confirmed commitments, its signature and native transaction absent, its withdrawal absent, and no authority signature. The followup admission pins that exact partial, all three member records totaling 812,818 lamports, and the predecessor admission/archive hashes. Fresh native absence and expiry proof must pass again when the owner reopens the claim. The update preserves the first archive, archives the second expired approval and admits one new unsigned request. Replays, changed history, concurrent consumption and a third renewal remain refused.

The claim popup now displays the full token mint and removes Network and repeated amount, wallet and fee copy. Other transaction summaries retain their existing rows.

Verification: all **1,531 root tests** passed with no failures or skips; independent review verified **78 focused cases**. Source and CSS budgets passed. The image was built from 2,994 verified Git source files; a network-disabled, read-only container matched 2,894 shipped files and imported the affected modules. Six live desktop/mobile Home and Rewards smoke cases passed. The public module bundle and browser source digest match the running image.

At **09:52:30 Bangkok time**, the app and three updated workers were healthy with zero restarts. All seven Mainnet and four retained Devnet infrastructure identities were unchanged. The three saved claim records remained hash-identical immediately across deployment, and the fresh admission had not been prepared. [Evidence](evidence/devnet-x-claim-poll-recovery-2026-12-12.json).

Owner action: hard-refresh funded.vip, connect the same receiving wallet and X identity, open this token's claim, review fresh fees and personally approve each required wallet prompt. Deployment did not prepare, sign, submit or pay the claim. A finalized owner payout and complete final fee/net accounting remain unverified until that journey completes.
