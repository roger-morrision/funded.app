# Mainnet exact-message signature fragments implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans; implement and review each task with behavioral tests first.

**Goal:** Close the missing offline signature-assembly building block for saved Standard/native launch messages.

**Architecture:** A pure function combines independently supplied signature fragments against a pinned original v0 message. Every input is canonical and bounded, every nonzero signature is verified, and conflicting contributions refuse instead of replacing bytes. Existing preparation, durable archive/registration admission, wallet collection and transport retain their separate responsibilities.

**Tech stack:** Existing Node 24, @solana/web3.js and project Ed25519 verification libraries; no new dependency.

**Design decisions:** Use independent fragments, not a claim that cumulative wallet responses preserved earlier signatures. Preserve exact blockhash, instruction/account/LUT bytes and all existing nonzero signatures. Original hashes establish consistency, not financial admission. Assembly may inspect expired originals without claiming current lifetime validity. Required compiled signer counts are bounded to the existing two/three-signer Standard subset. Return detached wire/hash/missing-signer results with transport, admission and activation false. Do not introduce key inputs, sign callbacks, store, environment, clock, RPC or submission.

## Task 1 — Pure assembly and real SDK regression coverage

Files: create `server/mainnet-launch-signatures.mjs` and `tests/security/mainnet-launch-signatures.test.mjs`; adjust truthful offline capability descriptors/tests only if a separate library capability can be stated without claiming wallet collection or transport.

- [ ] Specify the exact original/proposal pin fields and output contract in the module; verify against existing preparation and registration formats.
- [ ] Write failing tests before implementation: two/three-signers, all fragment orders, partial/missing signers, idempotence and detached inputs.
- [ ] Add refusals for changed message/fee payer/blockhash/instructions/privileges/LUTs, invalid or conflicting nonzero signatures, legacy/noncanonical/trailing/oversized wires and excessive fragments.
- [ ] Implement canonical parsing, original binding, complete signature verification and union without replacement.
- [ ] Exercise a real SDK-prepared Standard proposal, compare complete output with independently SDK-signed bytes, and run existing preparation/registration regressions.
- [ ] Verify no lifetime renewal or financial capability is granted; assess noncanonical signature encodings against native verification expectations.
- [ ] Root adds required behavioral cases to the security inventory, obtains independent review, runs affected/full suites and exact-source CI before integration.

## Review focus

Every nonzero input signature must be verified even when another fragment already supplies that slot. Cumulative wallet handoff continuity remains unimplemented. Neither a hash match nor complete signatures authorize transport, archive persistence, signing or admission. Preserve all prior gates and original-only recovery semantics.
