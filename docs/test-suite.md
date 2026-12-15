# Running tests

The complete security suite contains unit, integration, browser and source checks. Its total is not a unit-test count. Use the reviewed selections for focused development:

| Command | Coverage |
| --- | --- |
| `npm test` or `npm run test:unit` | Isolated module behavior; no filesystem fixtures, child processes, servers or browsers |
| `npm run test:integration` | Filesystem, HTTP, lifecycle and composed behavior fixtures |
| `npm run test:browser` | Chromium flows with application fixtures |
| `npm run test:source` | Static source/configuration assertions |
| `npm run test:security` | Complete canonical regression gate; still required in CI |

`test:security:unit` is a compatibility alias for the unit selection. It no longer expands the security directory glob into unrelated integration tests. Install dependencies with `npm ci`; browser/full runs also require `npx playwright install --with-deps chromium`. Node 24 is required.

`config/security-tests.json` defines required case names. `config/security-test-layers.json` assigns every canonical file exactly one layer. The runner rejects missing, extra or invalid assignments and empty selections before execution. Mixed files belong to integration until split with a clear behavior boundary. Selected required cases must pass; skipping, TODO, renaming or removing one fails the gate.

The full gate executes every registered case in its files, including additional cases beyond the required-name list. A smaller unit selection does not remove those files from CI. The application CI job avoids rerunning process retirement, recovery, reward shutdown and feed performance files after that same full gate; additional native and readiness checks remain.

Production and native custody checks keep their separate commands: `npm run test:production-integration` and `npm run verify:devnet-custody -- --source-archive <absolute tar> --source-sha256 <sha256>`. For another custom inventory, use `node scripts/security-tests.mjs --inventory <path>`; explicit `--layer` selections also need a complete matching `--layers <path>` registry. Fixture success is local regression evidence and does not constitute live deployment acceptance.

Remove a test only when its distinct assertions survive in another retained behavior check. Prefer shared fixtures and named scenarios within one public contract; preserve separate failure modes, wire formats, unknown-commit recovery and independent native fixture lifecycles.
