# Devnet Phantom post-approval follow-up — 11 December 2026

The owner reported that Phantom opens and approves, but funded.vip remains disconnected after release `ddcc8df9`. This follow-up addresses additional reproduced defects. Physical owner acceptance remains unconfirmed until the new release is tested in that browser.

- **SIWS byte compatibility:** genuine `Uint8Array` fields from another browser realm failed the client's realm-local `instanceof` checks even though the real server verifier accepted their exact cryptographic proof. The client now validates the intrinsic native brand and native length before copying into its own realm: public key 32 bytes, signature 64 bytes and signed message 1–6,144 bytes. Other view types, forged tags/lengths, incorrect keys and malformed sizes are rejected. Provider state, account identity, expiry and server proof checks remain mandatory.
- **Attempt ownership:** a rejected older connection to the same provider could clear the newer attempt's pending guard, allowing focus reconciliation to invalidate it. Cleanup now checks the exact pending request as well as the provider. Success, cancellation and manual disconnect retain their behavior.
- **Visible failure:** verification failures now display their existing exact error in the text-safe global toast. Previously that detail was placed only in launch status while the toast stayed generic. No automatic retry, second prompt or authentication fallback was added.

The valid-response compatibility defect and same-provider race were reproduced before fixing. This does not prove that the owner's actual Phantom instance returned a foreign-realm value or encountered that race.

## Verification state before activation

Focused auth/controller/queue tests passed, including real backend verification of valid foreign-realm proofs and negative cases which prove oversized or forged-length values are rejected before copying. The root suite passed 1,352 cases; the latest direct auth run passed 43 cases. Build, CSS and source-size checks passed. Independent review found no material issue.

The first integrated security run passed 1,420 of 1,421 cases. Its one failure was a stale CI cleanup expectation of three browser fixtures after two additional browser regressions had been added. The five actual synthetic browser failures exited and cleaned up correctly. The harness now derives exact case names/counts from the explicit security inventory, preserving all timeouts, output bounds and cancellation checks. New wallet/byte regressions are mandatory in that inventory. The isolated CI suite passed 4/4; the full security rerun must pass before activation.

Mainnet remains untouched. No real wallet sign-in, transaction, claim or browser reset is performed by the automated fixtures.
