# X OAuth Production Repair Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Restore richpad.fun X sign-in using the intended existing owner's X app.

**Architecture:** Correct the external registration and runtime configuration, retaining the existing OAuth code, PKCE, cookies, scopes and backend image. Verify the existing secret matches the selected app before promotion; stop and report if it does not. No application code change is currently proposed.

**Tech Stack:** X OAuth 2.0/PKCE, Node 24, Docker Compose, pinned SSH host, browser verification.

**Spec:** `data/qa-evidence/x-oauth-investigation-20261130/requirements.md`

## Global Constraints
- Mainnet contract activation stays false; do not transact, change funding, or alter financial policy.
- Intended existing app: `funded.vip`, ID `33467633`; current public client ID `aWM2aXRxdjVTS3F6eTlPaE0zSGo6MTpjaQ`.
- Production callback: `https://richpad.fun/api/x/oauth/callback`.
- Preserve `https://funded.vip/api/x/oauth/callback` and `tweet.read users.read`.
- Never regenerate or disclose credentials; existing secret reference must be verified first.

## Review Focus
- Wrong app/secret pairing: compare existing secret fingerprints before restart; halt on mismatch.
- Existing Devnet integration: retain the old callback exactly.
- Permission escalation: preserve Read and confidential Web app settings.
- Concurrent release drift: capture/recheck Compose hashes and running image/container identities under the existing release lock.
- False success: require real provider authorization/callback and `/api/x/me` authenticated status; an HTTP 302 alone does not establish login success.

### Task 1: Repair the X app/runtime pairing and verify real sign-in

**Files and external settings:**
- Test: `tmp/x-oauth-registration.test.mjs` (live outgoing request versus independently observed console registration).
- Evidence: `data/qa-evidence/x-oauth-investigation-20261130/`.
- External: X app `33467633` User authentication settings; append production callback only.
- Remote: new private, retained Compose override for the existing `richpad-mainnet` app's `X_CLIENT_ID` only, if current secret reference matches. No secret values in Git/evidence.

**Interfaces:** consumes live HTTP 302 OAuth parameters and the owner's console registration; produces a working provider callback and authenticated X session without changing signing/financial services.

- [ ] Run the registration checks; confirm current client/registered-callback mismatches fail and PKCE/cookie checks pass.
- [ ] Obtain plan review/execution-method selection as required by writing-plans.
- [ ] Compare the active console secret fingerprint to existing local/remote mounted references without printing secrets. Halt on mismatch rather than rotating or substituting unknown credentials.
- [ ] Add the exact richpad.fun callback to the existing app while retaining the old callback and all permissions.
- [ ] Record sanitized live baseline, old configuration, image and six unaffected container identities. Prepare/review an override changing only the app's public client ID; preserve the current matching secret reference.
- [ ] Under the existing release lock, reject drift, retain rollback files, and recreate only app with `--no-deps --no-build --pull never --wait`. Verify health, unchanged image/environment except client ID, unchanged other containers and activation=false. Restore exact retained config on failure.
- [ ] Refresh console/request observations and rerun the registration checks; require zero mismatches.
- [ ] Repeat owner-consented X login in browser, verify callback plus authenticated `/api/x/me`, then end that test session. If manual authorization is required, hand off only that step; do not claim complete login.
- [ ] Save verification/rollback references and report actual results. No source commit/merge is needed for a runtime-only repair; retain the plan and evidence for review.

Recommended execution: Native, because this is one small sequential configuration repair involving one shared browser session and one host.
