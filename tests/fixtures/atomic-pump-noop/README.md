# Offline atomic launch CPI fixture

This SBF program accepts only the synthetic golden fixture's `create_v2`
discriminator, data, and account shape. LiteSVM loads it under the Pump program
address. It performs no mutations and is not a Pump implementation. The tests
prove Funded's real Anchor account initialization, saved policy bytes, System
transfer CPI, and rollback; they do not prove live Pump compatibility.

Build with the installed Solana SBF tools:

```sh
cargo build-sbf --manifest-path tests/fixtures/atomic-pump-noop/Cargo.toml
```

Build the Funded candidate from the reviewed deployed base plus the atomic
entrypoint only. Use that same source and feature set for the host test crate.
Do not substitute unrelated unreleased account-layout changes. From the Funded
Cargo workspace, run (replace the two absolute paths):

```sh
FUNDED_ROUTER_TEST_SO=/absolute/path/funded_fee_router.so \
ATOMIC_PUMP_NOOP_TEST_SO=/absolute/path/atomic_pump_noop.so \
cargo test -p funded-fee-router --features devnet-v3-program,configurable-rich-assets --test atomic_launch_v1 -- --nocapture
```

The host crate also needs `tests/fixtures/atomic-launch-codec-v1.json` at its
repository-relative location for `include_str!`. No RPC or wallet files are used.
All keypairs are synthetic constant seeds. The separate transaction fee payer
lets failed transactions preserve an exact creator balance while still charging
the ordinary transaction fee.
