"""Turn a plain-language description into a PatientProfile.

Two interchangeable parsers share one interface:

* RuleBasedParser: free, offline, deterministic. Regexes plus small word lists.
* LLMParser: uses Claude with a strict JSON schema (tool use) to handle phrasing
  the rules miss. It falls back to the rule-based parser on any error, so the
  app never breaks because an API call failed.

`get_parser()` picks the LLM parser only when ANTHROPIC_API_KEY is set.
"""
from __future__ import annotations

import logging
import os
import re
from typing import Protocol

from .profile import PatientProfile
from .vocab import (AMBIGUOUS_CONDITIONS, CANADIAN_CITIES, CONDITIONS, COUNTRIES, US_CITIES,
                    US_STATES)

log = logging.getLogger(__name__)


class Parser(Protocol):
    name: str

    def parse(self, text: str) -> PatientProfile: ...


# ---------------------------------------------------------------- rule-based

_FEMALE = r"\b(woman|women|female|girl|lady|mother|mom|mum|daughter|wife|sister|grandmother|grandma|aunt|she|her)\b"
_MALE = r"\b(man|men|male|boy|guy|father|dad|son|husband|brother|grandfather|grandpa|uncle|he|him|his)\b"

_AGE_PATTERNS = [
    r"\b(\d{1,3})[\s-]*(?:years?|yrs?)[\s-]*old\b",
    r"\b(\d{1,3})[\s-]*(?:y/?o|yo)\b",
    r"\b(?:i am|i'm|im|aged?|age of|turned|is|she's|he's|she is|he is)\s+(\d{1,3})\b(?!\.\d)"
    r"(?!\s*(?:%|percent|mg|kg|lbs?|pounds|weeks|months|days))",
    r"\b(\d{1,3})\s+(?:years?|yrs?)\b",
    # "my husband, 62" / "my mom (70)"
    r"\b(?:son|daughter|mother|mom|mum|father|dad|wife|husband|sister|brother|partner|grandma|grandpa)"
    r"\s*[,(]\s*(\d{1,3})\b",
    # a bare number set off by commas: "not pregnant, 29, depression"
    r"(?:^|,)\s*(\d{1,3})\s*(?:,|\.|$)",
]


def _find_age(text: str) -> int | None:
    # Shorthand like "45M" or "34 F" is case-sensitive so "5 m" (metres) is not an age.
    m = re.search(r"\b(\d{1,3})\s?[MF]\b", text)
    candidates = [m] if m else []
    lowered = text.lower()
    candidates += [re.search(p, lowered) for p in _AGE_PATTERNS]
    for match in candidates:
        if match:
            age = int(match.group(1))
            if 0 < age <= 110:
                return age
    return None


def _find_sex(text: str) -> str | None:
    if re.search(r"\b\d{1,3}\s?F\b", text):
        return "female"
    if re.search(r"\b\d{1,3}\s?M\b", text):
        return "male"
    lowered = text.lower()
    f = re.search(_FEMALE, lowered)
    m = re.search(_MALE, lowered)
    if f and m:  # both mentioned: the earliest mention is usually the patient
        return "female" if f.start() < m.start() else "male"
    if f:
        return "female"
    if m:
        return "male"
    return None


def _find_pregnant(text: str) -> bool | None:
    lowered = text.lower()
    if re.search(r"\b(not|n't|never been)\s+(currently\s+)?pregnan", lowered) or "no pregnancy" in lowered:
        return False
    if re.search(r"\bpregnan|\bexpecting a baby\b", lowered):
        return True
    return None


def find_conditions(text: str) -> list[str]:
    """Return canonical condition names mentioned in the text, in order of appearance."""
    lowered = text.lower()
    hits: list[tuple[int, str]] = []
    for canonical, phrases in CONDITIONS.items():
        positions = [lowered.find(p) for p in phrases if re.search(r"\b" + re.escape(p), lowered)]
        positions = [p for p in positions if p >= 0]
        if positions:
            hits.append((min(positions), canonical))
    found = {c for _, c in hits}
    if not any("diabetes" in c for c in found):
        for word, canonical in AMBIGUOUS_CONDITIONS.items():
            m = re.search(r"\b" + word + r"\b", lowered)
            if m:
                hits.append((m.start(), canonical))
                break
    return [c for _, c in sorted(hits)]


def _find_location(text: str) -> tuple[str | None, str | None, str | None]:
    lowered = text.lower()
    city = state = country = None

    for name, st in {**US_CITIES}.items():
        if re.search(r"\b" + re.escape(name) + r"\b", lowered):
            city, state, country = name.title() if name != "nyc" else "New York", st, "United States"
            break
    if city is None:
        for name, province in CANADIAN_CITIES.items():
            if re.search(r"\b" + name + r"\b", lowered):
                city, state, country = name.title(), province, "Canada"
                break

    if state is None:
        for full in US_STATES.values():
            if full == "Washington" and re.search(r"washington,? d\.?c", lowered):
                state, country = "District of Columbia", "United States"
                break
            if re.search(r"\b" + re.escape(full.lower()) + r"\b", lowered):
                state, country = full, "United States"
                break
    if state is None:  # two-letter codes only after a comma, e.g. "Austin, TX"
        m = re.search(r",\s*([A-Z]{2})\b", text)
        if m and m.group(1) in US_STATES:
            state, country = US_STATES[m.group(1)], "United States"

    if country is None:
        for key, value in COUNTRIES.items():
            if len(key) <= 3:  # short codes must be written in capitals ("US", "UK")
                if re.search(r"\b" + re.escape(key.upper()) + r"(?![\w])", text):
                    country = value
                    break
            elif re.search(r"\b" + re.escape(key) + r"\b", lowered):
                country = value
                break
    return city, state, country


_OTHER_TERMS = [
    r"on insulin", r"metformin", r"chemo(?:therapy)?", r"radiation", r"surgery",
    r"inhaler", r"steroids?", r"dialysis", r"smok(?:e|er|ing)", r"breastfeeding",
    r"pacemaker", r"kidney disease", r"liver disease", r"hiv", r"stroke", r"heart attack",
    r"epilepsy|seizures?", r"cancer",
]


def _find_other_terms(text: str, conditions: list[str]) -> list[str]:
    lowered = text.lower()
    terms = []
    for pattern in _OTHER_TERMS:
        m = re.search(r"\b(?:" + pattern + r")\b", lowered)
        if m and not any(m.group(0) in c for c in conditions):
            terms.append(m.group(0))
    return terms


class RuleBasedParser:
    name = "rules"

    def parse(self, text: str) -> PatientProfile:
        conditions = find_conditions(text)
        city, state, country = _find_location(text)
        lowered = text.lower()
        return PatientProfile(
            conditions=conditions,
            age=_find_age(text),
            sex=_find_sex(text),
            pregnant=_find_pregnant(text),
            healthy_volunteer=bool(re.search(r"healthy volunteer|i(?:'m| am) healthy", lowered)),
            city=city,
            state=state,
            country=country,
            other_terms=_find_other_terms(text, conditions),
        )


# ---------------------------------------------------------------- LLM-based

_SYSTEM = (
    "You extract structured facts from a short message where someone describes a patient "
    "(themselves or a relative) to find clinical trials. Only record facts that are stated or "
    "clearly implied. Never guess age, sex or pregnancy. Use canonical condition names from "
    "this list when one fits: " + ", ".join(CONDITIONS) + ". Use full US state names and full "
    "country names. If the patient is a relative, describe the relative, not the writer."
)

_TOOL = {
    "name": "record_patient_profile",
    "description": "Record the patient facts extracted from the message.",
    "input_schema": PatientProfile.model_json_schema(),
}


class LLMParser:
    name = "llm"

    def __init__(self, client=None, model: str | None = None, fallback: Parser | None = None):
        if client is None:
            import anthropic  # imported lazily so the app runs without the package

            client = anthropic.Anthropic()
        self.client = client
        self.model = model or os.getenv("TRIAL_FINDER_MODEL", "claude-haiku-5-5")
        self.fallback = fallback or RuleBasedParser()

    def parse(self, text: str) -> PatientProfile:
        try:
            response = self.client.messages.create(
                model=self.model,
                max_tokens=600,
                system=_SYSTEM,
                tools=[_TOOL],
                tool_choice={"type": "tool", "name": _TOOL["name"]},
                messages=[{"role": "user", "content": text}],
            )
            block = next(b for b in response.content if getattr(b, "type", None) == "tool_use")
            profile = PatientProfile.model_validate(block.input)
            # Normalise condition names the model wrote freely back onto our vocabulary.
            normalised = find_conditions(" ; ".join(profile.conditions)) or profile.conditions
            return profile.model_copy(update={"conditions": normalised})
        except Exception as exc:  # network, quota, schema: never take the app down
            log.warning("LLM parse failed, using rules instead: %s", type(exc).__name__)
            return self.fallback.parse(text)


def get_parser() -> Parser:
    if os.getenv("ANTHROPIC_API_KEY"):
        return LLMParser()
    return RuleBasedParser()
