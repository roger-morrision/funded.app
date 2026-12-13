# X claim renewal timing release — 13 December 2026

funded.vip runs `11f194c1bf2e4534b4a89ab0f3a001962f56a04d`, image `sha256:5fb5b506ed95af5752791338721be275a2e5bb0eecdab25f09023b8683edc129`. The owner authorized deployment and claim-flow verification in this chat. The release starts from the exact running `66e26574` source and changes only the renewal module and its tests. Its patch image retains that immutable base image and replaces the two committed files; all 2,927 shipped Git files match the final release. The 100 already-absent files remain excluded by the original image build.

Initial program readiness now has its own bounded timeout before collecting native expiry observations. Final readiness and unsigned fee quoting run concurrently within the unchanged 30-second native-fact window. Session authorization is checked again after both complete. Exact original, source snapshot, expiry/absence, fee/rent, atomic comparison and one-use admission checks remain required.

The intermediate `a1645cfb` rollout exposed a remaining serial-read timeout during verification. The final concurrency change reproduced that failure in a regression and passed it without extending the native-evidence lifetime. Independent review found no actionable issue with timeout continuation, revocation or original preservation.

## Verification

- All 1,582 tests passed in the final full root run, with zero failures or skips. The additional final revocation regression passed separately; all 69 focused cases passed inside the exact final image with networking disabled and a read-only root filesystem. These counts overlap.
- The initial full syntax check covered 1,977 JavaScript files; the final changed module passed syntax checking. Source limits passed for 2,280 maintained files, and the final production build passed.
- The final deployed module prepared a fresh unsigned funding approval from a cloned copy of the owner's live Bk state in 76.682 seconds. It returned HTTP-contract status 202 for the funding phase, preserved its predecessor archive, and quoted 10,000 lamports for that phase. Its three retained funding credits total 812,818 lamports. This is funding preparation, not a finalized recipient payout or complete fee/net accounting.
- That diagnostic used a synthetic session and read-only database/RPC access, an in-memory store, no signing authority and no submission transport. It did not exercise the owner's physical Phantom approval. The live Rewards page rendered its anonymous X sign-in entry; authenticated owner acceptance still requires personal action.
- Public health returned HTTP 200 with `ok:true`; public launch configuration returned HTTP 200 with `ready:true`. App and agency worker are healthy on the exact final revision.
- All 13 retained container identities, including all seven Mainnet containers, stayed unchanged. Target runtime bindings and explicit private-network reservations were preserved. All five selected funding-record hashes remain identical to the pre-deployment census, and no live X payout schedule is recorded.

## Deployment and remaining owner action

The final configuration is `/opt/funded-vip-devnet/x-claim-renewal-11f194c1-20261213/compose.candidate.json`; its rollback configuration is retained beside it. The app, matching-build agency worker and tunnel were recreated from their current live configurations. No financial activation setting, database record, original approval or signing key was changed by verification.

Both rollouts exceeded the previous app's graceful-stop limit; Docker exit 137 was observed. Graceful financial draining is not certified by this release. The selected claim originals were independently verified unchanged afterward, and the replacement services are healthy.

The owner must refresh Rewards, sign in with the same X identity and receiving wallet, review the current phase fees and personally approve fresh Phantom prompts. A live finalized payout and final reward/fee/net accounting remain unverified until that journey completes.

[Structured deployment evidence](evidence/devnet-x-claim-renewal-timing-2026-12-13.json).
