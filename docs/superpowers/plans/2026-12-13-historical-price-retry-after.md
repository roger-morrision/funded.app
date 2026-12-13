# Historical-price Retry-After implementation plan

> **For agentic workers:** Use superpowers:subagent-driven-development or superpowers:executing-plans; implement and review each task with behavioral tests first.

**Goal:** Correct the reproduced provider retry-contract violation and retain useful secret-free diagnostics.

**Architecture:** Keep the existing per-reader serial queue and bounded attempts. A valid HTTP 429 Retry-After creates a reader-wide cooldown that survives an exhausted call; each queued RPC retains its original deadline. No request may start before the provider cooldown, and no delay extends a deadline. Fail closed when the allowed wait cannot fit the remaining deadline.

**Tech stack:** Existing Node fetch, timers and test adapters; no new dependency.

**Design decisions:** Preserve the selected historical provider, finalized evidence checks, 120-second historical-age boundary, five pages of 100 records, three retries/four attempts, and 20-second per-RPC deadline including queue time. Parse seconds and HTTP-date headers conservatively. Retain only allowlisted method, HTTP status, numeric RPC code, attempts and bounded timing diagnostics; never retain URL, API key, parameters or raw provider body. This fixes retry behavior, not the unknown live provider-account quota or positive Daily Bonus acceptance.

## Task 1 — Cooldown and bounded diagnostics

Files: `server/daily-bonus-helius-price.mjs`, its existing focused tests, and the smallest existing worker failure-status boundary needed to retain a sanitized projection.

- [ ] Reproduce a 429 advertising a longer Retry-After than the current exponential backoff.
- [ ] Add failing tests for no early retry, shared reader cooldown after exhaustion, deadline/queue/cancellation behavior, malformed or past headers and secret-free diagnostics.
- [ ] Implement cooldown handling without extra attempts or deadline extension; preserve previous fallback pacing when no valid header exists.
- [ ] Preserve numeric RPC error diagnostics without adding retries for previously nonretryable JSON-RPC errors.
- [ ] Add safe worker-status projection and prove URL/key/parameter/body strings cannot leak through it.
- [ ] Run existing finality, provenance, historical-bound and Daily Bonus worker tests.
- [ ] Root adds required inventory cases, obtains independent review, runs full suites and exact-source CI before integration.

## Review focus

Cooldown must survive final-attempt 429 and be honored by the next queued RPC. Abort/timeout must not release a late fetch into an extra attempt. Provider-controlled text is never a public diagnostic. An expired deadline cannot become a new retry window. Existing live sources and financially significant history bounds remain authoritative.
