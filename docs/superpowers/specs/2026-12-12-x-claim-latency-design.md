# Faster X claim verification

The user approved fixing the diagnosed claim latency. The current client can poll the unsigned base job after relaying a signed approval, which can return an older preparation while the signed phase still runs. Verification also fetches the same finalized transaction payload repeatedly within one operation. The fix preserves every financial authorization and original-recovery boundary.

## Exact attempt observation

For the existing job-backed V3 X batch execute route, add an authenticated read-only status route. Both endpoints use the same canonical token, X owner, receiving wallet, program identity and optional wallet approval ID to select a job. A status lookup must never create a job, resume wallet input, sign, submit or invoke execution. Missing/expired jobs produce a bounded original-only recovery response; no automatic replacement executes. Completed results remain available for the bounded existing retention interval.

Successful authorized response delivery may update ephemeral cache bookkeeping, so a new explicit execute checks the current ledger instead of replaying an already delivered preparation. The old response remains available for bounded status/lost-response observation. Delivery of an early preview does not consume a different terminal receipt; an unauthorized or revoked observer cannot acknowledge a response.

The client follows `/v3-x-claim-batch/status` after a retryable verifying response and retains the approval ID from that exact execute request. It removes all signed transaction bytes from status polls. Initial preparation uses the unsigned base identity; each signed phase uses its own approval identity. Wallet switches, cancellation and deadlines still stop every request. Non-job-backed and non-X flows retain their existing protocol.

## Finalized transaction payload reuse

Each X execute operation owns a bounded memoized connection shared by its trusted internal funding callbacks. Cache only successful non-null transaction payloads requested explicitly at finalized commitment, keyed by the complete fetch configuration and signature on that connection. Coalesce matching in-flight fetches, evict failures/null/failed receipts, and return independent payload snapshots that preserve SDK message behavior. Do not share this cache across requests, wallets or global processes.

Signature status, genesis, deployment/ProgramData, target accounts, balances, fees, blockhash lifetime, simulation, source eligibility, current X/wallet sessions and finalized payout validation must still execute fresh. Reusing a payload is not reusing a whole proof. Pending originals and paid entitlements retain their existing identities. The offline baseline is 30 finalized payload fetches for six phase originals; a prototype reduced that to 12 with all other recorded calls unchanged. This is a call-count measurement, not a wall-clock promise.

## Progress

Pass bounded progress events through the client claim request wrapper: preparing, awaiting wallet approval, wallet approval received, and checking the exact phase. Events contain only known phase names and public mint/wallet identity, never signed bytes. Existing modal/fee surfaces show those events with current framing and typography. Only the existing fully validated paid receipt may show success. Blocked and uncertain claims keep their explicit recovery states; no timer continues after a terminal response. No wider Rewards redesign or persistent approval migration is included.

## Scope

Work in the existing isolated worktree on a new branch. Deploy Devnet only under the existing authorization. Mainnet remains untouched. Do not approve an owner transaction, retire saved approvals, repeat historical funding/Daily payouts, or claim live payout acceptance from fixtures.
