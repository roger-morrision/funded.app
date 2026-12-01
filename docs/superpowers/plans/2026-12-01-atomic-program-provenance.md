# Atomic Devnet program provenance

Program: `9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf` (Devnet only).

The upgrade uses source branch `codex/atomic-launch-program-v1`, commit
`0f1ca9c3d03031e6830f89b22ab9372339c3f285`, based on the deployed reviewed
source `872d53d3e3aa77bb3fa2b9e4eae78f1bb3e7947b`. It adds the atomic launch
entry and strict decoder without importing unrelated unreleased financial or
account-layout changes from the app branch's contract sources. Rebuild that
program branch, not the app branch, to reproduce this executable.

Build: Agave 4.1.0, platform-tools v1.54, SBF architecture v0,
`--features devnet-v3-program,configurable-rich-assets --locked`, release opt=z,
strip=true, default workspace LTO/overflow/codegen settings.
Set `FUNDED_DEVNET_PROGRAM_ID=9E7wuzUbNLpauYH5BR6qPmg6mjb5qsZJW96zjLJELfCf`
when building. The program upgrade transaction is
`671ZcmWtYwRqcACrZtrp2vMEdFznxXdPaDQ5FNzNDCtToeYMLZ5FoSkViH8UGKFT7BWGMTZWf1F5X76NPtaXvmB6`.

- ELF: 1,251,280 bytes; SHA256 `ade10dbf3446fe3ee3713e00b57562a630ec5cf5dffcc2d98495e98b29c4a684`.
- Finalized ProgramData SHA256: `8620382101dbb144a0cc5f3af1ce5c7f861f3766b8a75a127010b6444c3c9fc0`.
- Capacity extension: 20,667 bytes. Upgrade authority unchanged.
- Verified exact executable bytes, zero padding, loader identity, closed upgrade
  buffer and unchanged hashes/owners for 11 existing configuration/policy accounts.
- No QA funding loan was needed. Authority balance after upgrade: 9.239909353
  Devnet SOL, above its protected 3 SOL reserve.

Offline evidence: 20 Rust unit tests, two compiled-handler LiteSVM tests
(initialization/CPI and rollback), and 29 existing on-chain VM flow regressions.
The strict Pump VM stub does not establish live Pump compatibility; live launch
and registration acceptance are separate required rollout checks.

Single approval remains subject to Solana packet size: oversized combinations
are rejected before signing. The explicit compute limit and bounded Phantom
priority-price addition are included in packet checks. Current paired-USDC
and some developer-buy/promotion/name combinations exceed the packet budget.
