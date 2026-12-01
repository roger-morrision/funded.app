# Single-approval Devnet acceptance

Live funded.vip release: `4c9027a77f7c8ad6ce27155f353e46368e8304fb`.
Image: `sha256:e2a66b9f050abbc820b8e0cdd2e864ed45f0130fb791606a0fd4eca7d4a783b0`.
Program and source provenance are recorded in
[the program manifest](2026-12-01-atomic-program-provenance.md).

Both tests used the existing in-app QA creator on Devnet, the current RICH mint,
the current 0.02 SOL launch fee and 100 bps trade policy, and a strict 0.1 SOL
per-launch spend cap. No personal wallet was signed. No QA funding loan was used.

| Launch | Mint | Wallet transaction requests | Wallet message requests | Finalized payer debit |
| --- | --- | --- | --- | --- |
| Standard, zero developer buy | `5N6CB7Jy48pQRbdLPcJziwD5jtLsqT3w7o6G8DhcAtY6` | 1 | 0 | 0.036124193 SOL |
| Standard, 0.005 SOL developer buy, 300s Devnet escrow | `AMGDPboHyWbFRaXP6nzfugGmos7KJXb2McWWXA7VpJ5f` | 1 | 0 | 0.042798903 SOL |

Finalized launch signatures:

- Standard: `5HVNiML6zehiuiseycRCRzCJuNYYS5b74NqTLn1XvufZ9PvifgvbQZs8rEfmmVpDriX2ynYkv39Jcd3vq3ueuqHu`.
- Escrow: `rF5FeAoGMqVxuvNxFVdtj1E9NxYDzwYckRG6hBxkdbTxKaWV85uo8KMj6TeoR8LAZvWBkDJftM7SWMFYu1bv447`.

Each finalized receipt proves router/policy initialization, Pump creation,
30,000,000 tokens in the community reserve, and the exact quoted service fee in
one atomic transaction. Both server registrations returned onchainVerified=true
using the transaction-bound intent, without a policy message signature.
The developer escrow contains exactly 17,418,827.535986 tokens, the immutable
300-second deadline and the original QA creator recipient.

The same app trade builder subsequently bought 0.005 SOL of the standard mint
and sold half the received tokens. Both finalized with exact 1% service-fee
credits (50,000 and 24,577 lamports) to the configured trade recipient. The
separate Pump creator router remained the registered mint router. Both trade
history wakeups returned HTTP 202. Net trade-test debit was 0.002626954 SOL.

- Buy: `4EcXGDQCegABdKd4Kjez9hsmiGPc9qcqCQ5LUfkQAFuLDxEVBHPgYtJ7BW46aQnuGqtJjHhP3Gt2DMK73dabkzed`.
- Sell: `4yx7oks21BXuRKEw7fnnFpZTUbenZbYUDhDHny3hYf541FRokcJEy87WnV5KKVdPcDePvy6VXh8Y9wNoQpJhzjNJ`.

The escrow QA helper initially used RPC blockTime in place of the Pump creation
event's Clock timestamp. These differed by one second. Read-only inspection
verified the event and saved escrow timestamps match exactly; the existing
receipt was registered with zero additional approvals or broadcasts.
This was corrected in the ignored helper, without relaxing product validation.
An initial Node QA run also needed the same metadata-origin substitution Vite
performs for the deployed funded.vip build; it requested no wallet approval and
submitted no transaction.

Checks: 303 security cases, 280 required cases, 20 Rust unit tests, two compiled
atomic-handler VM tests and 29 existing VM flow tests passed. Live simulations
used 396,430 and 440,783 compute units, confirming that an explicit compute limit
is necessary. Packet regressions include two signature slots and Phantom's
bounded priority-price addition.

All seven Mainnet containers and richpad.fun public health remained unchanged.
Public test-wallet routes remained disabled. The independent price signer keeps
its existing 2 SOL daily/0.2 SOL order caps and persistent journal.

Limits: one approval applies to supported packets after wallet connection.
Paired-USDC and some developer-buy/promotion/long-name combinations exceed the
packet budget and stop before signing. These launch checks do not complete the
separate X-proof replay or full 26-recipient airdrop acceptance checks.
