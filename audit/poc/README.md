# Proof-of-concept status

| File | Finding | Status |
|---|---|---|
| `rotation_strands_reward_vault.rs` | F-03 | Written, **not compiled or run** (no Rust/Anchor/Solana/Node/git on the audit machine). |

F-01, F-02, F-04 and F-05 are established by source reading only; no PoC exists for them. A suggested test outline for each
is in `REPORT.md` under "Regression tests".

## Running F-03

Needs Rust 1.97.1 (`rust-toolchain.toml`), Solana SBF tools, Anchor 1.2.0.

```powershell
cd contracts\funded-fee-router
cargo build-sbf
Copy-Item ..\..\audit\poc\rotation_strands_reward_vault.rs programs\funded-fee-router\tests\audit_rotation_strands_vault.rs
cargo test -p funded-fee-router --test audit_rotation_strands_vault
```

The test uses the default (non-network) feature set. The checked-in test `tests/support/mod.rs` reads
`target/deploy/funded_fee_router.so` unless `FUNDED_ROUTER_TEST_SO` is set. Delete the copied file afterwards
if it should not stay in the crate.

A passing run shows that neither the previous authority nor the successor can commit the 5 SOL of uncommitted vault balance
after rotation. It does not prove no other instruction can: that part rests on the source review in `REPORT.md`.
