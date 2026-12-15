# Test Suite Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Remove demonstrated duplication and make the unit command select actual unit tests while retaining complete regression coverage.

**Architecture:** Preserve config/security-tests.json as the required-case inventory. A reviewed path-to-layer registry partitions it for developer commands; the complete gate validates that partition. Independent workers consolidate test families while the integrator owns runner, manifests and CI.

**Tech Stack:** Existing Node 24 node:test runner, JSON inventories, GitHub Actions; no dependencies.

**Spec:** ../specs/2026-12-15-test-suite-cleanup.md

## Global Constraints

- Preserve every distinct financial, custody, recovery, signing and authorization scenario.
- Unit files must not launch servers, browsers, child processes, databases, or filesystem fixtures.
- Keep the complete security gate in CI and keep custom production/native inventories working.
- No application, contract, deployment, financial-data or dependency changes.

## Review Focus

- Missing or extra layer entries must fail before test execution.
- A selected skipped, TODO, missing or failing required case must still fail the gate.
- An empty or unknown selection must fail; the full selection must equal the disjoint union.
- Custom production and native inventories must retain their existing behavior without a layer registry.
- Consolidation must preserve poison-getter, signed-message, unknown-commit and late-archive assertions.

### Task 1: Consolidate audited overlapping cases

**Files:** custody resident-client, funding-intent, resident-role, reservation-journal/source-admission; native preparation-finalizers; launch-mobile-signing/mobile-policy-message, CI environment, launch-registration browser and reminder tests. Keep native launch-setup eligibility cases separate because their fixtures share fixed mount paths and require independent cleanup.

**Interfaces:** Keep retained test names where possible. Report removed/renamed names to the integrator; only the integrator edits inventories.

- [x] Consolidate only the audited equivalent public contracts and remove tests demonstrably covered by retained behavior.
- [x] Run affected portable/browser files and verify changed native cases in the strict native runner.
- [x] Map every removed name to retained assertions in the evidence document.

### Task 2: Separate developer test commands without weakening the full gate

**Files:** scripts/security-tests.mjs, tests/security-runner.test.mjs, config/security-test-layers.json, config/security-tests.json, config/devnet-custody-native-tests.json, package.json.

**Interfaces:** runSecurityTests adds optional layer and layers options; absent layer preserves custom-inventory behavior. CLI adds --layer and --layers. Registry schemaVersion 1 contains a layers object mapping exact inventory paths to unit/integration/browser/source.

- [x] Add a real subprocess test proving each selection executes only its own file and all executes the union.
- [x] Add fail-closed registry/selection scenarios and extend selected required-case failure checks; confirm red before implementing selection.
- [x] Implement validated selection before node:test execution, then run the runner contract tests.
- [x] Individually review layer classifications and reconcile required names with actual retained cases.
- [x] Add npm test, test:unit, test:integration, test:browser and test:source; keep full test:security and correct test:security:unit.

### Task 3: Remove repeated CI work and verify the final suite

**Files:** .github/workflows/ci.yml, docs/test-suite.md, docs/evidence/test-suite-cleanup-2026-12-15.json.

**Interfaces:** The complete security step remains a prerequisite; additional native/readiness checks remain unless their exact files already run in that same job.

- [x] Remove the five same-job repeated files (30 actual cases); keep all additional files.
- [x] Run source checks, full security selection, unit selection and strict changed native coverage; inspect counts and errors.
- [x] Obtain independent coverage and integration reviews; resolve findings and repeat affected checks.
- [x] Record measured before/after counts and limitations, commit and fast-forward local main under the user's standing instruction.
