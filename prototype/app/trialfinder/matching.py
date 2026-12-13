"""Check one patient profile against one trial and explain each check in plain words.

Each check returns PASS, FAIL or UNKNOWN (we can't tell from what we know).
Location is a practical concern, not an eligibility rule, so it can only
NOTE, never FAIL. The verdict is:

* "likely"   - every eligibility check passed
* "possible" - nothing ruled it out, but something is unknown
* "unlikely" - at least one eligibility check failed
"""
from __future__ import annotations

from dataclasses import asdict, dataclass, field

from .criteria import find_lines, plain_words, split_criteria
from .ctgov import OPEN_STATUSES, Trial, trial_conditions
from .profile import PatientProfile
from .vocab import display_name

PASS, FAIL, UNKNOWN, NOTE = "pass", "fail", "unknown", "note"
_VERDICT_RANK = {"likely": 2, "possible": 1, "unlikely": 0}


@dataclass
class Check:
    name: str
    status: str
    reason: str


@dataclass
class MatchResult:
    trial: Trial
    verdict: str
    checks: list[Check] = field(default_factory=list)
    nearby_sites: list[str] = field(default_factory=list)
    plain_inclusion: list[str] = field(default_factory=list)
    plain_exclusion: list[str] = field(default_factory=list)

    @property
    def sort_key(self) -> tuple:
        passes = sum(c.status == PASS for c in self.checks)
        return (_VERDICT_RANK[self.verdict], bool(self.nearby_sites), passes)

    def to_dict(self) -> dict:
        t = self.trial
        return {
            "nct_id": t.nct_id,
            "title": t.title,
            "url": t.url,
            "status": t.status,
            "phases": t.phases,
            "interventions": t.interventions[:5],
            "summary": t.summary[:600],
            "verdict": self.verdict,
            "checks": [asdict(c) for c in self.checks],
            "nearby_sites": self.nearby_sites[:3],
            "site_count": len(t.locations),
            "plain_inclusion": self.plain_inclusion,
            "plain_exclusion": self.plain_exclusion,
        }


def _fmt_age(value: float) -> str:
    return f"{value:g}" if value >= 1 else f"{round(value * 12)} months"


def check_status(trial: Trial) -> Check:
    if trial.status in OPEN_STATUSES:
        return Check("Open to new people", PASS, "The trial is currently looking for participants.")
    return Check("Open to new people", FAIL, f"The trial's status is {trial.status.replace('_', ' ').lower()}.")


def check_condition(profile: PatientProfile, trial: Trial) -> Check:
    if not profile.conditions:
        return Check("Condition", UNKNOWN, "We couldn't tell which condition you have.")
    shared = set(profile.conditions) & set(trial_conditions(trial))
    if shared:
        return Check("Condition", PASS, "The trial studies " + ", ".join(display_name(c) for c in sorted(shared)) + ".")
    return Check("Condition", UNKNOWN,
                 "The trial lists " + ", ".join(trial.conditions[:3]) + ", which may or may not match yours.")


def check_age(profile: PatientProfile, trial: Trial) -> Check:
    lo, hi = trial.min_age, trial.max_age
    if lo is None and hi is None:
        return Check("Age", PASS, "The trial has no age limit.")
    if lo is not None and hi is not None:
        rule = f"ages {_fmt_age(lo)} to {_fmt_age(hi)}"
    elif lo is not None:
        rule = f"ages {_fmt_age(lo)} and up"
    else:
        rule = f"ages up to {_fmt_age(hi)}"
    if profile.age is None:
        return Check("Age", UNKNOWN, f"The trial accepts {rule}. Add your age to check this.")
    if lo is not None and profile.age < lo:
        return Check("Age", FAIL, f"The trial accepts {rule}, and you're {profile.age}.")
    if hi is not None and profile.age > hi:
        return Check("Age", FAIL, f"The trial accepts {rule}, and you're {profile.age}.")
    return Check("Age", PASS, f"The trial accepts {rule}, and you're {profile.age}.")


def check_sex(profile: PatientProfile, trial: Trial) -> Check:
    if trial.sex in ("ALL", "", None):
        return Check("Sex", PASS, "The trial is open to all sexes.")
    wanted = trial.sex.lower()
    if profile.sex is None:
        return Check("Sex", UNKNOWN, f"The trial is only for {wanted} participants.")
    if profile.sex == wanted:
        return Check("Sex", PASS, f"The trial is for {wanted} participants.")
    return Check("Sex", FAIL, f"The trial is only for {wanted} participants.")


def check_healthy(profile: PatientProfile, trial: Trial) -> Check | None:
    if profile.healthy_volunteer and not trial.healthy_volunteers:
        return Check("Healthy volunteers", FAIL, "The trial is for people who have the condition, not healthy volunteers.")
    return None


def check_pregnancy(profile: PatientProfile, exclusion: list[str]) -> Check | None:
    lines = find_lines(exclusion, r"pregnan")
    if not lines:
        return None
    if profile.pregnant:
        return Check("Pregnancy", FAIL, "The trial can't include people who are pregnant: “"
                     + plain_words(lines[0], 160) + "”")
    if profile.pregnant is None and profile.sex != "male":
        return Check("Pregnancy", NOTE, "People who are pregnant can't take part in this trial.")
    return None


def check_other_terms(profile: PatientProfile, exclusion: list[str]) -> list[Check]:
    checks = []
    for term in profile.other_terms:
        stem = term.split()[-1].rstrip("s")[:6]
        lines = find_lines(exclusion, r"\b" + stem)
        if lines:
            checks.append(Check(f"You mentioned “{term}”", UNKNOWN,
                                "The trial lists this as a possible reason someone can't join: “"
                                + plain_words(lines[0], 160) + "” Ask the study team."))
    return checks


def nearby_sites(profile: PatientProfile, trial: Trial) -> tuple[list[str], Check | None]:
    if not (profile.country or profile.state):
        return [], None
    sites = [l for l in trial.locations
             if (not profile.country or l.country == profile.country)
             and (not profile.state or l.state == profile.state)]
    if sites:
        return [s.label() for s in sites], Check("Location", PASS,
                                                 f"It has {len(sites)} site(s) near {profile.state or profile.country}.")
    if profile.state and profile.country:
        same_country = sorted({l.state or l.city or "" for l in trial.locations
                               if l.country == profile.country} - {""})
        if same_country:
            return [], Check("Location", NOTE, f"No sites in {profile.state}, but there are sites in "
                             + ", ".join(same_country[:4]) + ".")
    countries = sorted({l.country for l in trial.locations if l.country})
    where = ", ".join(countries[:4]) or "places not listed"
    return [], Check("Location", NOTE, f"No sites near {profile.state or profile.country}. Sites are in {where}.")


def match_trial(profile: PatientProfile, trial: Trial) -> MatchResult:
    criteria = split_criteria(trial.criteria_text)
    checks: list[Check] = [
        check_status(trial),
        check_condition(profile, trial),
        check_age(profile, trial),
        check_sex(profile, trial),
    ]
    for extra in (check_healthy(profile, trial), check_pregnancy(profile, criteria.exclusion)):
        if extra:
            checks.append(extra)
    checks += check_other_terms(profile, criteria.exclusion)
    sites, location_check = nearby_sites(profile, trial)
    if location_check:
        checks.append(location_check)

    if any(c.status == FAIL for c in checks):
        verdict = "unlikely"
    elif any(c.status == UNKNOWN for c in checks):
        verdict = "possible"
    else:
        verdict = "likely"

    return MatchResult(
        trial=trial,
        verdict=verdict,
        checks=checks,
        nearby_sites=sites,
        plain_inclusion=[plain_words(l) for l in criteria.inclusion[:6]],
        plain_exclusion=[plain_words(l) for l in criteria.exclusion[:6]],
    )


def rank(profile: PatientProfile, trials: list[Trial]) -> list[MatchResult]:
    results = [match_trial(profile, t) for t in trials]
    return sorted(results, key=lambda r: r.sort_key, reverse=True)
