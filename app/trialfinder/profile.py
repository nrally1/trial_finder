"""The structured patient profile that every parser produces.

Keeping one small, typed model in the middle means the rule-based parser,
the LLM parser, the matcher and the eval all speak the same language.
"""
from __future__ import annotations

from pydantic import BaseModel, Field

from .vocab import display_name


class PatientProfile(BaseModel):
    conditions: list[str] = Field(
        default_factory=list,
        description="Canonical condition names, e.g. 'type 2 diabetes'.",
    )
    age: int | None = Field(default=None, ge=0, le=120)
    sex: str | None = Field(default=None, description="'female', 'male' or None if not stated.")
    pregnant: bool | None = Field(default=None, description="True/False only if stated.")
    healthy_volunteer: bool = False
    city: str | None = None
    state: str | None = None
    country: str | None = None
    other_terms: list[str] = Field(
        default_factory=list,
        description="Other relevant facts in plain words, e.g. 'on insulin', 'prior chemotherapy'.",
    )

    def summary(self) -> str:
        """A one-line, human-readable read-back of what we understood."""
        parts: list[str] = []
        if self.age is not None:
            parts.append(f"{self.age} years old")
        if self.sex:
            parts.append(self.sex)
        if self.conditions:
            parts.append("with " + ", ".join(display_name(c) for c in self.conditions))
        if self.pregnant:
            parts.append("pregnant")
        place = ", ".join(p for p in (self.city, self.state, self.country) if p)
        if place:
            parts.append("near " + place)
        return "; ".join(parts) if parts else "Nothing specific yet"
