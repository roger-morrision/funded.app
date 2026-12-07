# Mainnet community snapshot approval (manual, offline upgrade authority)

Answers condition P2-1 of `docs/reviews/mainnet-independent-review-2026-12-07.md`.

## Why this is manual

`approve_community_snapshot` must be signed by the program's upgrade authority, and
the unclaimed remainder of each community drop goes to that key. The owner keeps the
upgrade authority `5ThgFz4yFPX6fQ8mdaPjtKXeYYA6RwEMjkC2vaPMA6oi` offline (F-05). A
server holding it could upgrade the program and drain every vault, so:

- `server/community-app-owner.mjs` refuses to load the app-owner key on any cluster
  other than Devnet (test: `tests/community-app-owner.test.mjs`).
- The automatic delivery runtime (`server/community-delivery-runtime.mjs`) runs only on
  Devnet.
- On Mainnet, leave `FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE` unset. Never point it or
  `FUNDED_ADMIN_OPERATIONS_SIGNER_FILE` at the upgrade-authority key.

## Procedure for each migrated coin

The claim window is 30 days from the snapshot block time (`manifest.expiresAt`).
Approve well before that; after it, approval is refused and the drop cannot open.

1. An admin confirms the snapshot manifest and hash for the mint in the admin view
   (`/api/airdrops/claims/status?mint=<mint>`).
2. The admin requests the unsigned instruction (admin session or API token):
   `POST /api/airdrops/claims/approval-instruction` with
   `{ "mint": "<mint>", "appOwner": "5ThgFz4yFPX6fQ8mdaPjtKXeYYA6RwEMjkC2vaPMA6oi" }`.
   The response is the program id, the account list and the base64 data.
3. The owner checks, on the device that holds the key:
   - the program id is the reviewed Mainnet program;
   - the instruction's only signer is the upgrade authority;
   - the mint and the snapshot hash match step 1.
4. The owner builds a transaction from that single instruction, with the upgrade
   authority as fee payer and a fresh blockhash. They sign it with the cold wallet
   (hardware wallet or air-gapped signer) and send it. The key never touches the
   server.
5. The server's opening step picks up the approval account when it reaches finalized
   commitment. Record the signature in the operations log.

## Not covered

There is no packaged offline-signing tool yet; step 4 uses the owner's own wallet
tooling. A separate on-chain approver role, so that the upgrade authority is not
needed per drop, would be a later program release and needs its own review.
