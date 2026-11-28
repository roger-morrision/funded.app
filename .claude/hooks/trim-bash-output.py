#!/usr/bin/env python3
"""PostToolUse hook: trims funded.app's noisiest Bash commands before Claude
sees their output (test runs, review:* scripts, remote deploy I/O). Other
Bash commands pass through untouched. Uses the official PostToolUse
`updatedToolOutput` field (Claude Code hooks reference), which only changes
what Claude reads — telemetry still records the full original output.
"""
import json
import re
import sys

NOISY_COMMAND = re.compile(
    r"node\s+--test|npm run (review|test:smoke)|remote-io\.py",
)

HEAD = 30
TAIL = 100
KEEP_PATTERN = re.compile(
    r"fail|error|not ok|exception|traceback|✓|✗|pass|summary|total|duration|# tests|# pass|# fail",
    re.IGNORECASE,
)
MAX_EXTRACTED = 40


def trim(stdout):
    lines = stdout.split("\n")
    if len(lines) <= HEAD + TAIL:
        return None

    head, middle, tail = lines[:HEAD], lines[HEAD:-TAIL], lines[-TAIL:]
    extracted = [l for l in middle if KEEP_PATTERN.search(l)][:MAX_EXTRACTED]

    parts = head
    omitted = len(middle) - len(extracted)
    parts.append(f"...[{omitted} lines omitted]...")
    if extracted:
        parts.append("-- matching fail/error/summary lines from the omitted region --")
        parts.extend(extracted)
    parts += tail
    return "\n".join(parts)


def main() -> None:
    try:
        event = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except Exception:
        return

    command = event.get("tool_input", {}).get("command", "")
    if not isinstance(command, str) or not NOISY_COMMAND.search(command):
        return

    resp = event.get("tool_response")
    if not isinstance(resp, dict) or not isinstance(resp.get("stdout"), str):
        return

    trimmed = trim(resp["stdout"])
    if trimmed is None:
        return

    out = {
        "hookSpecificOutput": {
            "hookEventName": "PostToolUse",
            "updatedToolOutput": {**resp, "stdout": trimmed},
        }
    }
    sys.stdout.write(json.dumps(out))


if __name__ == "__main__":
    main()
