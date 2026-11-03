#!/usr/bin/env python3
"""Reject commit messages that are not conventional commits.

DEVELOPMENT.md section 7.6 settles on conventional commits. The subject must read:

    type(optional scope)!: summary

Allowed types are listed below. Merge, revert and fixup commits pass untouched.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

TYPES = (
    "feat",
    "fix",
    "docs",
    "style",
    "refactor",
    "perf",
    "test",
    "build",
    "ci",
    "chore",
    "revert",
)

PATTERN = re.compile(rf"^(?:{'|'.join(TYPES)})(?:\([a-z0-9][a-z0-9._/-]*\))?!?: .+")
SKIP_PREFIXES = ("Merge ", "Revert ", "fixup!", "squash!")
MAX_SUBJECT = 72


def main(argv: list[str]) -> int:
    if len(argv) < 2:
        print("usage: check_commit_msg.py <path-to-COMMIT_EDITMSG>", file=sys.stderr)
        return 2

    raw = Path(argv[1]).read_text(encoding="utf-8")
    lines = [ln for ln in raw.splitlines() if not ln.startswith("#")]
    subject = next((ln for ln in lines if ln.strip()), "")

    if subject.startswith(SKIP_PREFIXES):
        return 0

    if not PATTERN.match(subject):
        print(
            "\nCommit message must be a conventional commit.\n\n"
            f"  got:      {subject!r}\n"
            "  expected: type(scope): summary\n\n"
            f"  types:    {', '.join(TYPES)}\n"
            "  examples: feat(words): add Excel import report\n"
            "            fix(sync): keep deleted ids across a failed apply\n"
            "            chore(deps)!: drop Node 20\n",
            file=sys.stderr,
        )
        return 1

    if len(subject) > MAX_SUBJECT:
        print(
            f"\nSubject is {len(subject)} characters; keep it to {MAX_SUBJECT}.\n  {subject}\n",
            file=sys.stderr,
        )
        return 1

    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
