# Exact Devnet X funding approval renewal

The owner-authorized renewal covers only the receiving wallet and Bk mint pinned in `config/devnet-x-approval-renewals.json`: three source credits totaling **812,818 lamports**. The prior partially signed approval is expired. Previously the ordinary original-only guard could only retain that approval and refuse a fresh request.

The committed admission pins the original envelope, request, wallet wire/message/signature and immutable member records. Before consuming it, the server rechecks the selected deployment, session, source allocations and the actual wallet-refreshed blockhash. Compatible fresh observations must show that the old signature/transaction and withdrawal are absent and that the actual old blockhash is invalid at both finalized and confirmed commitments. A missing, failed or inconsistent observation refuses renewal.

One atomic update archives the complete expired attempt and its native absence observations, records the one-use admission, and installs a fresh **unsigned** funding request. Concurrent requests and restart reuse that persisted request. The captured outer-claim guard also compares all selected funding and claim records inside this update, preventing an unrelated original from starting signing during the proof window and consuming the admission.

The receiving wallet must review the fresh fee/rent preview and personally sign the new request. The existing authority-signing reservation, message/fee/rent validation, transport, native receipt verification and immutable funding accounting remain in use. Replaying the archived bytes, adding a signing marker, changing sources or using another wallet/mint/context cannot authorize renewal. The renewed draft cannot itself consume another renewal. Other claims and Mainnet are outside this admission.

## Verification

The root renewal regressions cover the one-use flow, replay, malformed or missing native observations, signature/account appearance, actual refreshed-blockhash validity, fee/rent/balance/lifetime limits, deadline/session/state races, foreign original races, genuine outer-fee readers, JSONB ordering and restart. Every case is registered in `config/security-tests.json`.

`tests/native-linux/x-wallet-approval-renewal-postgres.test.mjs` additionally exercises real disposable PostgreSQL with durable settings and Unix-socket-only access. It verifies competing requests, connection restart, one persisted approval, preserved archived bytes and synthetic wallet-approved completion. Its explicit environment guard prevents accidental use as an ordinary or production database test.

All transaction signatures and balances used by those tests are synthetic. No live prepare, signing, submission, funding or payout is established by this implementation or its tests. A separate Devnet deployment and the owner's personal approval are still required to exercise the renewed request.

Deployment update: the [12 December Devnet release](devnet-exact-x-renewal-release-2026-12-12.md) is live. The owner must still review and approve the fresh request; the implementation tests above do not establish this claim's payout.
