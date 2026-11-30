"""Deterministic replacement for audit-style phrasing in model-generated colleague fields."""

from __future__ import annotations

import re

AUDIT_WORD_REPLACEMENTS: tuple[tuple[str, str], ...] = (
    ("可回溯性", "能查到出处"),
    ("可回溯", "能查到出处"),
    ("口径", "标准"),
    ("待确认", "还没核实"),
    ("如实说明", "直接说明"),
)

_REPLACEMENT_MAP: dict[str, str] = dict(AUDIT_WORD_REPLACEMENTS)
_AUDIT_WORD_RE = re.compile(
    "|".join(
        re.escape(word)
        for word, _ in sorted(AUDIT_WORD_REPLACEMENTS, key=lambda pair: len(pair[0]), reverse=True)
    )
)


def replace_audit_words(text: str) -> str:
    """Replace whole occurrences of the four audit words, keeping everything else byte-for-byte."""
    if not text:
        return text
    return _AUDIT_WORD_RE.sub(lambda match: _REPLACEMENT_MAP[match.group(0)], text)
