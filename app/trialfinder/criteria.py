"""Split ClinicalTrials.gov free-text eligibility into inclusion and exclusion bullets,
and rewrite jargon into plain words.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from .vocab import GLOSSARY

_INCLUSION = re.compile(r"^\s*(key\s+)?inclusion criteria\b.*$", re.IGNORECASE)
_EXCLUSION = re.compile(r"^\s*(key\s+)?exclusion criteria\b.*$", re.IGNORECASE)
_BULLET = re.compile(r"^\s*(?:[*\-•]|\d+[.)])\s+")


@dataclass
class Criteria:
    inclusion: list[str] = field(default_factory=list)
    exclusion: list[str] = field(default_factory=list)


def split_criteria(text: str) -> Criteria:
    result = Criteria()
    current: list[str] | None = None
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        if _INCLUSION.match(line):
            current = result.inclusion
            continue
        if _EXCLUSION.match(line):
            current = result.exclusion
            continue
        if current is None:  # text before any heading counts as inclusion
            current = result.inclusion
        cleaned = _BULLET.sub("", line).strip()
        if _BULLET.match(raw) or not current:
            current.append(cleaned)
        else:  # a wrapped continuation line belongs to the previous bullet
            current[-1] = f"{current[-1]} {cleaned}"
    return result


def find_lines(lines: list[str], pattern: str) -> list[str]:
    rx = re.compile(pattern, re.IGNORECASE)
    return [l for l in lines if rx.search(l)]


def plain_words(line: str, max_len: int = 220) -> str:
    """Swap common jargon for plain words and trim very long bullets."""
    out = line
    for term, plain in GLOSSARY.items():
        out = re.sub(r"\b" + re.escape(term) + r"\b", plain, out, count=1, flags=re.IGNORECASE)
    if len(out) > max_len:
        out = out[: max_len].rsplit(" ", 1)[0] + "..."
    return out
