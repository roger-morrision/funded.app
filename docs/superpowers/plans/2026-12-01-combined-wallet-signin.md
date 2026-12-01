# Combined Wallet Connection and Sign-in

The user approved minimizing QR connection to one approval and reusing the verified session. Current QR connection performs a wallet-signed Phantom connect followed by a separate automatic signMessage. Browser connections call connect before ownership sign-in.

Design: use a server-issued, expiring, single-use challenge. Desktop providers with signIn use SIWS. QR Phantom uses its existing wallet-signed connect session, but only authenticates if the signed app_url exactly includes the server's fresh nonce URL; origin/chain/cluster/wallet/timestamp and signature must verify. Never accept an ordinary reusable connect token as login proof. If the wallet omits the binding or lacks combined support, connect only and request protected-feature authentication on demand; do not automatically prompt twice. Existing server sessions, authorization, admin checks and transaction signing stay intact. Cancellation does not silently trigger another approval. Suppress connect-event races during a deliberate connection request.

Contract: POST /api/referrals/session/combined/prepare {kind:'siws'|'phantom-connect'} -> {challengeId,kind,origin,cluster,expiresAt,input? (SIWS),appUrl? (nonce-bound connect)}. POST /api/referrals/session/combined/verify {challengeId,kind,wallet,signedMessage? (base64),signature? (base58),session? (base58),signatureType?} -> existing authenticated/wallet/expiresAt/admin JSON and the same secure HttpOnly session cookies. Both endpoints validate the configured request origin; verifier binds server cluster and consumes a valid proof once atomically. No raw encryption secret is sent to server. SIWS message is exact standard message with server nonce/domain/URI/chain/time and canonical returned wallet.

# Implementation Plan

> For agentic workers: use test-driven development with independent security review before release.

Goal: one initial wallet approval with verified combined sign-in when supported, and no automatic second signature on fallback.
Architecture: isolated combined-proof verifier and existing auth-session issuance; small client connection helper shared by QR and browser connect integration.
Tech stack: existing JavaScript/Node, TweetNaCl, Solana SDK; no new dependencies.

- [x] Backend fail-first signature, nonce, origin, cluster, expiry, replay/concurrency and cookie-boundary tests; implement combined challenge endpoints using existing session storage.
- [x] Client fail-first QR nonce URL, signed-session redemption, missing binding fallback, cancellation, session restore and SIWS one-call tests; integrate connection without duplicate event-driven sign-in.
- [x] Independently review authentication boundaries and regress legacy protected features/mobile transaction verification.
- [x] Run complete security inventory/build and browser UI checks; merge/push and deploy funded.vip only. Preserve Mainnet and existing on-chain evidence. Report any physical-phone verification limitation honestly.

Primary references: https://github.com/phantom/sign-in-with-solana and https://github.com/phantom/docs/blob/master/phantom-deeplinks/handling-sessions.md . Signed Phantom sessions include app_url, timestamp, chain and cluster; their normal non-expiring nature is why fresh nonce binding is required here. Query preservation on real mobile remains a compatibility condition, with a safe fallback.

Verification before deployment: full security inventory 419/419 passed (396 required), production build passed, source budgets passed, isolated built-browser desktop/mobile dialog checks passed. Independent review found no remaining authentication blockers after account-change, cancellation cleanup and passive activation fixes. Physical Phantom query preservation remains unverified; safe connect-only fallback is mandatory.

Live PostgreSQL testing caught the missing combined-challenge namespace in the database CHECK constraint. Added an explicit allowlist regression (confirmed failing before the schema fix), then included the namespace in the existing idempotent schema migration. File-store tests alone were insufficient for deployment acceptance.

Deployed 6750818f448036adf1274ddffa45d2287df40fd9 to funded.vip Devnet. Final security 420/420, 397 required; build, source budgets, desktop/mobile dialog and nine merged X-handle browser checks passed. Live public HTTP SIWS and nonce-bound Phantom-format signed proofs passed against PostgreSQL with the existing QA creator (four messages, zero transactions). Seven Mainnet containers and public health unchanged. Physical mobile Phantom approval remains unverified. Evidence: docs/evidence/combined-wallet-auth-2026-12-01.json.
