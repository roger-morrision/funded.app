# Mainnet guardian cover (automatic)

Owner decision, 7 December 2026: guardian cover runs **automatically on the server**,
in its own container. This answers condition P2-2 of
`docs/reviews/mainnet-independent-review-2026-12-07.md`. That condition asks for a
guardian response that fits inside the 1-hour reward review window.

## What it protects against

The hot operator key can commit a reward cycle with any Merkle root and any amount up to
the vault's uncommitted balance. The program waits 1 hour before such a cycle can pay out.
During that hour only the guardian (or the upgrade owner) can cancel it, and the guardian
can also pause the protocol.

The watcher closes that window without anyone on call:

1. **The app records each cycle before creating it.** `server/automatic-reward-chain.mjs`
   writes an intent with the exact vault, cycle id, root, asset, total, cutoff, payout
   time and leaf count. The intent goes into the reward ledger (`guardianCycleIntents`) and
   is written before the cycle is sent. On Mainnet the app refuses to create a cycle
   without an intent recorder. Code: `server/guardian-cycle-intents.mjs`.
2. **The watcher checks every cycle on-chain.** `server/guardian-watch.mjs` runs every 60
   seconds at confirmed commitment. It lists every reserved, not fully paid reward cycle
   of the program. A cycle with no intent, or with any field that differs from its
   intent, can only have been signed outside the app. For such a cycle the watcher:
   - **pauses** the protocol, which stops every operator-driven action (turn this off with
     `FUNDED_GUARDIAN_PAUSE_ON_UNEXPECTED=false`);
   - **cancels** the cycle;
   - **emails** the admin with the cycle, the reason and the transaction signatures.
3. **It fails safe.** If the ledger is missing or unreadable, or the on-chain guardian is
   not the watcher's key, it emails and does **not** cancel anything. A wrong mount can
   never look like "no intents".

The guardian key can only cancel and pause. It cannot move funds, unpause, change the
guardian or upgrade the program; those need the offline upgrade owner
`5Thg…6oi`. A leaked guardian key can therefore only pause payouts. The upgrade owner can
undo that and set a new guardian.

**Not covered.**
- A full takeover of the server: an attacker there could stop the watcher. For that case,
  the outflow email alerts and the offline upgrade owner remain the backstop.
- The 1-hour automation withdrawal delay for operations payouts is not watched yet.

## Identities

| Role | Address | Where |
|---|---|---|
| Guardian (watcher) | `7RH4Wdmj5Z6ixiKJgcTdxnPPyqmE6m2vt6uio6naFxNZ` | `.secrets/mainnet-operational-identities/guardianWatcher.json` (local, git-ignored); server copy for the container only |
| Retired offline guardian | `Dmf2SqmWybu1KF4PjmqfJcfszJQq8UnS7zH8ZAYNqHQQ` | not used |

`config/mainnet-deployment-plan.json` keeps the role field name `offlineGuardian` so the
setup tooling is unchanged. Its value is now the watcher key. `configureGuard` in
`scripts/mainnet-setup-unsigned.mjs` therefore sets the watcher as guardian at activation.

## Activation steps (after the program deployment is approved)

1. Back up `guardianWatcher.json` with the other Mainnet keys.
2. Fund the guardian with **0.05 SOL** for transaction fees. A pause and a cancel cost
   about 10,000 lamports.
3. Copy the key to the server, readable only by uid 1000 (mode 0400). Never put it in the
   app container.
4. Configure the guard with the upgrade owner. `configureGuard` comes from
   `scripts/mainnet-setup-unsigned.mjs`, or use
   `node scripts/protocol-guard-instruction.mjs configure <program> <upgradeOwner> 7RH4…FxNZ <dailyCapLamports>`.
5. Start the service: layer `compose.guardian-watch.yml` with `FUNDED_APP_IMAGE` pinned to
   the deployed digest.
   - Point `GUARDIAN_SOLANA_RPC_URL` at an RPC endpoint, preferably one that does not go
     through the app's gateway.
   - Check that the app's reward ledger volume is the `funded_reward_ledger` volume
     mounted here.
6. Confirm the "Guardian watcher started" email, then check that each tick logs
   `"canAct":true` (`docker logs`).
7. Drill on the deployed program before rewards go live:
   - create one cycle through the app (it matches, so nothing happens);
   - create one cycle with the operator key outside the app (it is cancelled, the protocol
     pauses and an email arrives);
   - unpause with the upgrade owner.

## Manual fallback

Build an instruction with `scripts/protocol-guard-instruction.mjs pause|cancel …`. Sign it
with the guardian or the upgrade owner.
