"""ClinicalTrials.gov API v2: fetch studies and turn them into a small Trial model.

Two sources share one interface (`search(profile) -> list[Trial]`):

* CtGovClient: the live public API (no key needed).
* SnapshotClient: a saved JSON snapshot in the same API v2 shape, used for
  tests, the eval set, and as a fallback when the live API can't be reached.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

import httpx

from .parsing import find_conditions
from .profile import PatientProfile

API_URL = "https://clinicaltrials.gov/api/v2/studies"
OPEN_STATUSES = {"RECRUITING", "NOT_YET_RECRUITING", "ENROLLING_BY_INVITATION"}
DEFAULT_SNAPSHOT = Path(__file__).resolve().parents[2] / "data" / "snapshot" / "trials.json"

_UNIT_IN_YEARS = {"year": 1.0, "month": 1 / 12, "week": 1 / 52, "day": 1 / 365, "hour": 1 / 8760,
                  "minute": 1 / 525600}


def parse_age(value: str | None) -> float | None:
    """'18 Years' -> 18.0, '6 Months' -> 0.5, None or 'N/A' -> None."""
    if not value:
        return None
    m = re.match(r"\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)", value)
    if not m:
        return None
    unit = m.group(2).lower().rstrip("s")
    return float(m.group(1)) * _UNIT_IN_YEARS.get(unit, 1.0)


@dataclass
class Location:
    facility: str | None
    city: str | None
    state: str | None
    country: str | None

    def label(self) -> str:
        return ", ".join(p for p in (self.facility, self.city, self.state, self.country) if p)


@dataclass
class Trial:
    nct_id: str
    title: str
    status: str
    summary: str = ""
    conditions: list[str] = field(default_factory=list)
    phases: list[str] = field(default_factory=list)
    interventions: list[str] = field(default_factory=list)
    criteria_text: str = ""
    min_age: float | None = None
    max_age: float | None = None
    min_age_label: str | None = None
    max_age_label: str | None = None
    sex: str = "ALL"
    healthy_volunteers: bool = False
    locations: list[Location] = field(default_factory=list)

    @property
    def url(self) -> str:
        return f"https://clinicaltrials.gov/study/{self.nct_id}"

    @classmethod
    def from_api(cls, study: dict) -> "Trial":
        ps = study.get("protocolSection", {})
        ident = ps.get("identificationModule", {})
        elig = ps.get("eligibilityModule", {})
        arms = ps.get("armsInterventionsModule", {})
        locs = ps.get("contactsLocationsModule", {}).get("locations", [])
        return cls(
            nct_id=ident.get("nctId", ""),
            title=ident.get("briefTitle", ""),
            status=ps.get("statusModule", {}).get("overallStatus", "UNKNOWN"),
            summary=ps.get("descriptionModule", {}).get("briefSummary", ""),
            conditions=ps.get("conditionsModule", {}).get("conditions", []),
            phases=ps.get("designModule", {}).get("phases", []) or [],
            interventions=[i.get("name", "") for i in arms.get("interventions", [])],
            criteria_text=elig.get("eligibilityCriteria", ""),
            min_age=parse_age(elig.get("minimumAge")),
            max_age=parse_age(elig.get("maximumAge")),
            min_age_label=elig.get("minimumAge"),
            max_age_label=elig.get("maximumAge"),
            sex=elig.get("sex", "ALL"),
            healthy_volunteers=bool(elig.get("healthyVolunteers", False)),
            locations=[Location(l.get("facility"), l.get("city"), l.get("state"), l.get("country"))
                       for l in locs],
        )


class TrialSource(Protocol):
    name: str

    def search(self, profile: PatientProfile, limit: int = 20) -> list[Trial]: ...


class CtGovClient:
    """Live search against ClinicalTrials.gov. One request per search, no API key."""

    name = "live"
    FIELDS = ",".join([
        "NCTId", "BriefTitle", "OverallStatus", "BriefSummary", "Condition", "Phase",
        "InterventionName", "InterventionType", "EligibilityCriteria", "HealthyVolunteers",
        "Sex", "MinimumAge", "MaximumAge", "LocationFacility", "LocationCity", "LocationState",
        "LocationCountry",
    ])

    def __init__(self, http: httpx.Client | None = None, timeout: float = 10.0):
        self.http = http or httpx.Client(timeout=timeout, headers={"User-Agent": "trial-finder/0.1"})

    def build_params(self, profile: PatientProfile, limit: int) -> dict:
        params = {
            "query.cond": " OR ".join(f'"{c}"' for c in profile.conditions) or None,
            "filter.overallStatus": ",".join(sorted(OPEN_STATUSES)),
            "pageSize": limit,
            "fields": self.FIELDS,
            "format": "json",
        }
        place = profile.state or profile.country
        if place:
            params["query.locn"] = place
        return {k: v for k, v in params.items() if v is not None}

    def search(self, profile: PatientProfile, limit: int = 20) -> list[Trial]:
        if not profile.conditions:
            return []
        response = self.http.get(API_URL, params=self.build_params(profile, limit))
        response.raise_for_status()
        return [Trial.from_api(s) for s in response.json().get("studies", [])]


class SnapshotClient:
    """Search a saved snapshot the same way, by condition (location is checked later)."""

    name = "snapshot"

    def __init__(self, path: Path | str = DEFAULT_SNAPSHOT):
        data = json.loads(Path(path).read_text())
        self.trials = [Trial.from_api(s) for s in data["studies"]]
        self.snapshot_date = data.get("snapshot_date")

    def search(self, profile: PatientProfile, limit: int = 20) -> list[Trial]:
        wanted = set(profile.conditions)
        if not wanted:
            return []
        hits = [t for t in self.trials
                if t.status in OPEN_STATUSES and wanted & set(trial_conditions(t))]
        return hits[:limit]


def trial_conditions(trial: Trial) -> list[str]:
    """Canonical condition names a trial is about, from its conditions list and title."""
    return find_conditions(" ; ".join(trial.conditions + [trial.title]))
