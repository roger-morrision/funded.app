# X rewards to the connected wallet

The authenticated X owner may claim unclaimed rewards to whichever wallet is currently connected and has proved ownership through the existing wallet sign-in. The receiving wallet need not be the profile's primary wallet or the wallet that funded an earlier, fully finalized reward-vault transfer.

The client captures the receiving wallet when the claim starts and sends that expectation on every request, poll and approval relay. The server compares it with its independently authenticated wallet session before any claim job or preparation. The expectation is an additional consistency check, never authorization by itself. Older clients without the expectation retain the existing signed-session behavior.

Changing wallets while a claim is preparing or prompting aborts that captured operation. Check the captured wallet immediately before each wallet approval and after each individual signature. A newly connected wallet must start its own operation; a prepared transaction must never be silently redirected.

Fully finalized, successful funding by another wallet may support a payout that is still unbound. Validate retained funding originals and native proofs against their original context, preserving source membership, hashes and amounts. Only the current recipient's verified fees count toward that wallet's costs. Foreign incomplete, failed, unsigned, wallet-only, signing or uncertain originals remain blocked. Paid rewards remain globally consumed, regardless of wallet.

Background legacy funding reconciliation must preserve modern wallet-native originals by leaving those rows to their dedicated recovery path, including when a native marker appears during an awaited receipt read. Ambiguous legacy funding from another user-paid wallet cannot establish modern retained-proof provenance; same-wallet recovery and authority-paid legacy behavior retain incomplete fee coverage. The retained map phase, signed attempt phase and native proof phase must agree.

Batch recovery compares the same members without changing their immutable stored order. A combined claim may finish exactly one remaining source through the existing single-source funding callback before binding the combined payout; a pending single source resumes its original context. Existing successful transfers must not repeat.

Fresh funding rechecks the originating X and receiving-wallet sessions after internal readiness and immediately before signing and transport. Selected-claim eligibility is checked in the durable signing reservation update. These checks use the existing asynchronous signer/RPC boundary; they cannot revoke an already produced signature. A late state or session change must preserve the complete signed original before stopping transport, rather than losing the wire during an archival guard.

Existing claim approvals, direct schedules and Merkle commitments remain immutable. Moving an existing unpaid claim with a saved approval is a separate policy decision awaiting the user's answer; this change must not reset that state or reuse its signature for another receiver.

Devnet alone may be deployed. Mainnet runtime, data, configuration and funds remain untouched. Owner wallet approvals and payouts require the owner; local fixtures cannot establish live payout acceptance.
