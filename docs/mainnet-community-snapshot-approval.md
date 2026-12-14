# Mainnet community snapshot approval (manual, offline upgrade authority)

Answers condition P2-1 of `docs/reviews/mainnet-independent-review-2026-12-07.md`.

## Why this is manual

`approve_community_snapshot` must be signed by the program's upgrade authority, and
the unclaimed remainder of each community drop goes to that key. The owner keeps the
upgrade authority `5ThgFz4yFPX6fQ8mdaPjtKXeYYA6RwEMjkC2vaPMA6oi` offline (F-05). A
server holding it could upgrade the program and drain every vault, so:

- `server/community-app-owner.mjs` refuses to load the app-owner key on any cluster
  other than Devnet. The former community-app-owner unit suite covered this guard.
- The automatic delivery runtime (`server/community-delivery-runtime.mjs`) runs only on
  Devnet.
- On Mainnet, leave `FUNDED_COMMUNITY_APP_OWNER_KEYPAIR_FILE` unset. Never point it or
  `FUNDED_ADMIN_OPERATIONS_SIGNER_FILE` at the upgrade-authority key.

## Procedure for each migrated coin

Use the immutable saved `manifest.expiresAt` and the independently verified frozen policy. Protected drops default to 30 days; agency configuration can select 300 seconds to 365 days. Approve before the original deadline; never reopen or extend an expired window. The tool below deliberately accepts the selected 30-day policy only; a different agency window is refused pending an explicitly reviewed policy-specific handoff.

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
5. Independently verify the finalized approval account and record its signature.
   Opening and delivery require a separately implemented and admitted Mainnet runtime;
   the existing Devnet delivery worker does not execute on Mainnet.

## Offline handoff tool

The maintained tool is `scripts/mainnet-snapshot-approval-offline.mjs`. It reads public artifacts only and has no signing, RPC or broadcast capability. Keys stay on the owner's cold device. Offline cryptographic and archive tests passed; genuine selected-key cold signing and live finality remain unverified. The current unadmitted Mainnet release makes preparation refuse. After admission, the full deployed ProgramData hash comes only from reviewedMainnetManifest(); the separate ELF SHA256 is metadata and cannot substitute for that full-account hash.

The template input JSON contains `record` (mint, creator, authority, programId, eligibilityMint and complete manifest) and `review` (independently reviewed original raw archive SHA256, canonical record hash and exact reviewed program-data hash). Hashes of JSON objects use the repository's `allocationAuditHash`. The archive is the original maintained raw snapshot archive, never current balances or a rebuilt partial cohort.

1. Create the template: `node scripts/mainnet-snapshot-approval-offline.mjs template --input public-input.json --archive original-archive.json --out review-template.json`. This verifies the archived signed migration/raw bank/replay, rebuilds the entire manifest, and displays canonical instruction bytes, ordered accounts/signers, all recipients and amounts, root, snapshot hash, migration, remainder recipient and the original deadline. The only signer is the selected offline upgrade owner; the fee payer is that same owner.
2. Review and retain the exact `templateHash` on the cold device. Independently verify the deployed program hash, current upgrade owner and frozen 30-day policy. The tool's archive checks establish captured-input consistency against the trusted hash; they are not a consensus proof or a fresh deployed-program check.
3. Obtain an explicit public lifetime JSON from the Mainnet online preparation device: `genesisHash`, `blockhash`, `lastValidBlockHeight`, `observedBlockHeight`, `observedAt`. Prepare with `prepare --input review-template.json --lifetime lifetime.json --approve-template <hash> --out unsigned-request.json`. The supplied observation must be at most 30 seconds old and retain at least 20 blocks. The template must still be inside its original snapshot deadline.
4. Review and retain `messageHash`, `unsignedTransactionHash` and `requestHash` as well as the template hash. Use the cold wallet's **Solana transaction-signing** interface to sign precisely the serialized message/unsigned transaction. Export its 64-byte detached Ed25519 transaction signature as base58. A text-authentication signature with a domain prefix is incompatible. This tool never loads the owner's key.
5. Import with `import --input unsigned-request.json --approve-template <hash> --approve-message <hash> --approve-request <hash> --signature <base58> --out signed-original.json`. Import verifies the exact original request, signer and message, and assembles one signed original. Output files are exclusive and fsynced. It never refreshes a blockhash or changes an account, amount, instruction or deadline after a signature.
6. Before any separate transport, independently check Mainnet genesis, deployed bytes, upgrade owner, frozen policy, exact fee/simulation, and the **same original** blockhash's current height/validity. The imported original is marked `transportAllowed:false`; import is cryptographic verification, not financial admission. Preserve an expired or uncertain signed original for reconciliation; never silently replace it. Record the independently finalized receipt in the operations log.

No genuine Mainnet snapshot has been cold signed or submitted by this work. Tests use synthetic archived banks and insecure fixture signers only. A separate on-chain approver role would require a later reviewed program release.
