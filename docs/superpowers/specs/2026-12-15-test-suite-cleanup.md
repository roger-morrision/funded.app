# Test suite cleanup

The previous default security run registered 2,380 cases in 371 files, with 2,297 required names. This is a combined regression suite, including filesystem, browser, HTTP, lifecycle and source checks. The unit script was a directory glob that also selected production integration work.

Clean up demonstrated overlap, not an arbitrary count. Preserve every distinct financial, custody, recovery, signing and authorization scenario. Consolidations must retain the relevant assertions and independent fixtures. Historical verification evidence remains unchanged.

Add reviewed unit, integration, browser and source selections from the canonical inventory. Each current file has exactly one layer. Unit files must not launch servers, browsers, child processes, databases, or filesystem fixtures. Mixed and uncertain files belong to integration. Keep the complete security gate in CI and keep custom production/native inventories working.

Make npm test and test:unit run the unit selection; retain test:security for the full gate and fix the misleading test:security:unit alias. Fail invalid, incomplete, unknown or empty selections before executing cases. Remove only the 30 same-job CI cases already covered by the complete security gate. Preserve Linux-only and other additional checks.

Record before/after counts, verification and the reason for every removed case. No application, contract, deployment, financial-data or dependency changes.
