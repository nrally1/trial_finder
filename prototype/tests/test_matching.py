from trialfinder.matching import FAIL, PASS, match_trial, rank
from trialfinder.profile import PatientProfile


def statuses(result):
    return {c.name: c.status for c in result.checks}


def test_age_limit_rules_out(trial):
    # NCT07409714 is for ages 14 to 24
    r = match_trial(PatientProfile(conditions=["type 2 diabetes"], age=55), trial("NCT07409714"))
    assert r.verdict == "unlikely" and statuses(r)["Age"] == FAIL


def test_sex_rule(trial):
    # NCT07958743 is female only
    man = PatientProfile(conditions=["breast cancer"], age=60, sex="male")
    assert match_trial(man, trial("NCT07958743")).verdict == "unlikely"


def test_unknown_facts_give_possible_not_unlikely(trial):
    r = match_trial(PatientProfile(conditions=["depression"], age=30), trial("NCT06766526"))  # male only
    assert r.verdict == "possible"


def test_pregnancy_exclusion(trial):
    p = PatientProfile(conditions=["breast cancer"], age=34, sex="female", pregnant=True)
    r = match_trial(p, trial("NCT06552091"))
    assert r.verdict == "unlikely" and statuses(r)["Pregnancy"] == FAIL


def test_location_is_a_note_not_a_failure(trial):
    p = PatientProfile(conditions=["type 2 diabetes"], age=40, sex="female", country="Japan")
    r = match_trial(p, trial("NCT07546929"))
    assert r.verdict == "likely" and statuses(r)["Location"] == "note"


def test_rank_puts_likely_first(snapshot):
    p = PatientProfile(conditions=["breast cancer"], age=60, sex="male")
    results = rank(p, snapshot.search(p))
    assert results[0].verdict == "likely" and results[-1].verdict == "unlikely"
    assert statuses(results[0])["Sex"] == PASS
