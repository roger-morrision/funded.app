#!/usr/bin/env python3
"""PreToolUse hook: when a Bash command runs the FULL test glob
(tests/*.test.mjs, no specific files named), nudge toward scoping to the
changed files' tests instead — the full ~560-test suite is for pre-ship
verification, not routine edits. Non-blocking: always allows the command.
"""
import json
import re
import sys

FULL_SUITE = re.compile(r"node\s+--test\b.*tests/\*\.test\.mjs")
SPECIFIC_FILE = re.compile(r"tests/[\w./-]+\.test\.mjs(?!\*)")


def main():
    try:
        event = json.loads(sys.stdin.buffer.read().decode("utf-8"))
    except Exception:
        return

    command = event.get("tool_input", {}).get("command", "")
    if not isinstance(command, str):
        return
    if not FULL_SUITE.search(command) or SPECIFIC_FILE.search(command):
        return

    out = {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "allow",
            "additionalContext": (
                "Reminder: this runs the full ~560-test suite. For a routine "
                "edit, prefer scoping to the changed files' tests "
                "(node --test tests/<specific>.test.mjs); run the full glob "
                "before shipping."
            ),
        }
    }
    sys.stdout.write(json.dumps(out))


if __name__ == "__main__":
    main()
