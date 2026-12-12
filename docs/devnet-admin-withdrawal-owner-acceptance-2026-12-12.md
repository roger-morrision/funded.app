# Owner admin withdrawal acceptance — 12 December 2026

The owner reported completing the admin withdrawal and supplied signature `5gxpDrTPtowhVkFJdjWsAkowTYsY65Tt5GacUpgJQydaucUrpvHnaxQwvXFnzL5j9Ju7BuhxJvFX9KFPuWSESsBe`. A fresh read-only verification on the deployed Devnet app independently matched the finalized native transfer to the saved PostgreSQL audit receipt and original withdrawal intent. The successful owner withdrawal journey is closed; no repeat withdrawal is needed.

| Verified item | Result |
|---|---|
| Runtime revision | `daa360685da3ed664bb54fdd160d4803973181a9` |
| Native transaction | Finalized, slot **532094214**, no on-chain error; one System Program transfer, two signatures |
| Source | `3nA4cRAKSXBupbRQ9gcktV7VkDL1E2Wn48VpjXMkp7Bm` |
| Signed-in admin destination / fee payer | `ER7zhtSwfSu7B5Wb7uFwnWSZPLMmezmSXieY5JyLFzXC` |
| Gross transfer / source debit | **100,000,000 lamports — 0.1 SOL** |
| Admin-paid network fee | **10,000 lamports — 0.00001 SOL** |
| Net admin balance increase | **99,990,000 lamports — 0.09999 SOL** |
| Source balances | 2,556,750,098 → 2,456,750,098 lamports |
| Admin balances | 459,519,470 → 559,509,470 lamports |
| Application records | Exactly one matching audit receipt and one finalized original intent; source, destination, amount, fee payer, blockhash and native slot agree |
| Authorization records | Email approval and wallet-session binding recorded on the original intent; identifiers and signed transaction bytes are omitted from the evidence |
| Source reserve | The original 100,000,000-lamport protected floor remains covered |

The verification confirmed the Devnet genesis and finalized signature status, then checked the exact instruction and native pre/post balances using the deployed receipt verifier. No application mutation, authority signing or transaction submission was performed. All seven Mainnet physical identities matched the preceding verification.

This closes the positive Devnet owner journey and exact receipt/accounting checks. It does not establish live duplicate/tamper, email-OTP replay/expiry, cap-exceedance, second-admin/delay or accepted-send crash/recovery cases. Existing automated guard coverage retains its separate scope. Mainnet financial acceptance is unchanged.

[Native and application evidence](evidence/devnet-owner-admin-withdrawal-2026-12-12.json) · [Devnet explorer receipt](https://explorer.solana.com/tx/5gxpDrTPtowhVkFJdjWsAkowTYsY65Tt5GacUpgJQydaucUrpvHnaxQwvXFnzL5j9Ju7BuhxJvFX9KFPuWSESsBe?cluster=devnet) · [Remaining acceptance ledger](devnet-mainnet-remaining-acceptance-2026-12-10.md)
