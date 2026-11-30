# Funding Component Validation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans for native execution or superpowers:subagent-driven-development if the owner selects delegation. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reject negative, boolean, malformed and unsafe-number cost components before they can understate an unsigned Mainnet funding estimate.

**Architecture:** Add one private input-conversion helper in the existing read-only estimator. Keep the estimator's return shape, unknown-budget handling, reserve accounting, removed aggregate cap and disabled deployment authorization intact.

**Tech Stack:** JavaScript BigInt, Node 24 node:test, existing required security inventory and GitHub Application checks.

**Spec:** Existing estimator contract in `scripts/mainnet-funding-plan.mjs`, its tests in `tests/security/mainnet-deployment-funding.test.mjs`, and the owner's requirement for exact, reviewable costs before spending. Baseline diagnostic: `tmp/funding-components-baseline-20261130-1110.stdout`.

## Global Constraints

- No deployment, wallet funding, key access, signing, transaction submission or activation.
- Preserve `maximumTotalSpendLamports: null`; this fix introduces no spend cap or financial-policy change.
- Preserve all existing valid estimates, explicit unknown budgets, the single operating reserve and `deploymentAuthorized: false`.
- Accept nonnegative BigInts, nonnegative safe-integer Numbers, and canonical unsigned decimal strings matching `0|[1-9][0-9]*`.
- Do not coerce booleans, null, undefined, negative values, unsafe/fractional Numbers, whitespace, signs, exponent or hexadecimal strings into costs.
- Never default an invalid or absent observed component to zero.

## Review Focus

1. Validate all three components independently: locked rent, fee allowance and margin.
2. Preserve zero for each supported input type.
3. Reject Numbers outside the safe-integer range; keep exact larger values supplied as strings or BigInts.
4. Keep intentionally unknown plan budgets incomplete and reserve accounting unchanged.
5. Keep deployment/fee-verification authorization false even when an estimate is otherwise complete.

## Task 1: Validate estimator inputs and require the regression checks in CI

**Files:**
- Modify: `scripts/mainnet-funding-plan.mjs`
- Modify: `tests/security/mainnet-deployment-funding.test.mjs`
- Modify: `config/security-tests.json`

**Interfaces:** Preserve `assessMainnetFunding(plan, {lockedLamports, feeAllowanceLamports, marginLamports})` and its existing output. A private converter returns an exact nonnegative BigInt or throws a field-specific error without echoing the input value.

- [ ] Run the existing funding test file under Node 24; retain the three-test baseline.
- [ ] Add `funding estimate rejects negative malformed and unsafe component costs`. For each of the three fields, reject `-1n`, `-1`, `'-1'`, `false`, `true`, `null`, `undefined`, `0.5`, `NaN`, `Infinity`, `Number.MAX_SAFE_INTEGER + 1`, `' 1'`, `'+1'`, `'1e3'`, `'0x10'` and `'01'`.
- [ ] Add `funding estimate preserves zero and exact large integer component costs`. Accept zero in all three supported types; assert exact addition of `'9007199254740993'`, `2n` and `3`, plus the unchanged single reserve. Assert deployment authorization stays false.
- [ ] Run the new cases before changing the estimator. Expected: rejection case fails on the currently accepted negative, boolean and unsafe values.
- [ ] Implement the private converter and replace only the three unguarded `BigInt(...)` conversions. Do not alter plan budgets or policy fields.
- [ ] Run the full funding test file. Expected: five tests pass, zero failures/skips/TODO.
- [ ] Add all five funding test names to the default required security inventory, preserving every existing entry.
- [ ] Run `node scripts/security-tests.mjs` under Node 24. Expected: every required case passes; record required and registered counts separately.
- [ ] Review the final diff and commit/push only these scoped files after fresh verification; verify the exact GitHub Linux CI result. Preserve any concurrent user edits and avoid an application deployment for this tooling-only correction.

## Execution Choice and Status

Awaiting the owner's plan review as required by the writing-plans skill. Recommended: native execution in the current checkout, explicitly approved, with no extra worktree for this small isolated change. If the owner chooses an isolated subagent implementation, create its workspace through the applicable worktree and subagent skills instead.

This plan approves neither Mainnet execution nor any wallet funding. The current bug is limited to an unsigned planning estimate; existing deployment authorization remains false.
