# Codex context workflow

This repository has two local code tools that reduce the amount of source text sent into a Codex conversation:

1. Use Code Context Engine `context_search` for a specific code question. Start with a small `top_k` and `max_tokens`; expand only a result you need. The project config excludes build output, browser traces, and other generated data from future indexing.
2. Use the code review graph when the task depends on callers, imports, tests, or change impact. Start with its minimal context tool, refresh the graph if it reports a stale checkout, then request only the relationship needed.
3. For a known file, read the relevant lines directly. Keep search and command output bounded. Run focused tests for changed behavior and expand testing only when a concrete risk remains.

After substantial source edits, refresh the local search index with `cce index`. Use `cce savings` to inspect its estimated context reduction. That estimate compares retrieved content with a larger codebase baseline; it is not a measurement of billed AI tokens. Search and graph output must be confirmed by source inspection and tests before claiming behavior works.
