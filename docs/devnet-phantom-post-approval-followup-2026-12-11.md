# Devnet Phantom post-approval follow-up — 11 December 2026

**Superseded application identity:** [`61710708`](devnet-phantom-native-address-fix-2026-12-11.md) is now deployed. The owner's subsequent exact `Invalid wallet account` error exposed the additional native Phantom response format mismatch, which that release fixes. The source, deployment and verification below remain dated evidence; actual owner acceptance is still pending.

The owner reported that Phantom opens and approves, but funded.vip remains disconnected after release `ddcc8df9`. This follow-up addresses additional reproduced defects. Physical owner acceptance remains unconfirmed until the new release is tested in that browser.

Release **`ddb123b7f28c4b5ea698ffae2b556a1786262fdb`** is deployed on Devnet in image **`sha256:2ba61085fbdf7fcf79c0a1be1154d42c76d45cc0ee7bd88cc20dcc62b204213f`**, using `/opt/funded-vip-devnet/ddb123b7-phantom-post-approval/compose.json`. It supersedes the preceding application release. [Deployment evidence](evidence/devnet-phantom-post-approval-deployed-2026-12-11.json).

- **SIWS byte compatibility:** genuine `Uint8Array` fields from another browser realm failed the client's realm-local `instanceof` checks even though the real server verifier accepted their exact cryptographic proof. The client now validates the intrinsic native brand and native length before copying into its own realm: public key 32 bytes, signature 64 bytes and signed message 1–6,144 bytes. Other view types, forged tags/lengths, incorrect keys and malformed sizes are rejected. Provider state, account identity, expiry and server proof checks remain mandatory.
- **Attempt ownership:** a rejected older connection to the same provider could clear the newer attempt's pending guard, allowing focus reconciliation to invalidate it. Cleanup now checks the exact pending request as well as the provider. Success, cancellation and manual disconnect retain their behavior.
- **Visible failure:** verification failures now display their existing exact error in the text-safe global toast. Previously that detail was placed only in launch status while the toast stayed generic. No automatic retry, second prompt or authentication fallback was added.

The valid-response compatibility defect and same-provider race were reproduced before fixing. This does not prove that the owner's actual Phantom instance returned a foreign-realm value or encountered that race.

## Verification and deployment

Focused auth/controller/queue tests passed, including real backend verification of valid foreign-realm proofs and negative cases which prove oversized or forged-length values are rejected before copying. The root suite passed 1,352 cases; the latest direct auth run passed 43 cases. Build, CSS and source-size checks passed. Independent review found no material issue.

The first integrated security run passed 1,420 of 1,421 cases. Its one failure was a stale CI cleanup expectation of three browser fixtures after two additional browser regressions had been added. The five actual synthetic browser failures exited and cleaned up correctly. The harness now derives exact case names/counts from the explicit security inventory, preserving all timeouts, output bounds and cancellation checks. New wallet/byte regressions are mandatory in that inventory. The isolated CI suite passed 4/4. The final integrated security rerun passed **1,431/1,431**, including **1,367/1,367 mandatory regressions**, with zero failures or skips. Overlapping suite counts are not added together.

All 2,917 staged Git blobs and 1,042 shipped runtime/root/script blobs matched the committed source. Activation retained the database, RPC gateway, cache and price signer, and replaced only the Devnet app, three workers and tunnel. Public status, health and build settings returned 200 with the expected release and Devnet settings. At 07:49:39 UTC, launch readiness was true with no reasons. Six deployed Rewards/Explore/Portfolio desktop/mobile smoke cases passed with zero failures, skips or flaky cases.

All nine Devnet services were running with all eight configured health checks healthy and zero restarts in the final capture. The fee collector needed its initial scan after startup; it subsequently reported ready after checking 61 launches, with zero settlement errors, without a restart. All seven Mainnet container ID/image/start-time tuples matched the pre-deployment capture exactly.

The remaining owner action is to hard-refresh funded.vip with Ctrl+Shift+R, connect once to Phantom and approve. Confirm that the wallet address appears; if it remains disconnected, retain the exact visible `Connection failed: …` message. No repeat buy or claim is needed for this connection check. Actual Phantom acceptance and the ESCLG4 payout remain unverified.

Mainnet remains untouched. No real wallet sign-in, transaction, claim or browser reset is performed by the automated fixtures.
