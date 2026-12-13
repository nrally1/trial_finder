from trialfinder.criteria import plain_words, split_criteria

TEXT = """Inclusion Criteria:

* Adults aged 18 or older
* HbA1c between 7% and 10%
  measured at screening

Exclusion Criteria:

1. Pregnant or breastfeeding
2. eGFR below 30
"""


def test_split_criteria_handles_bullets_numbers_and_wrapped_lines():
    c = split_criteria(TEXT)
    assert c.inclusion == ["Adults aged 18 or older", "HbA1c between 7% and 10% measured at screening"]
    assert c.exclusion == ["Pregnant or breastfeeding", "eGFR below 30"]


def test_plain_words_explains_jargon():
    assert "kidney function" in plain_words("eGFR below 30")


def test_every_snapshot_trial_has_criteria(snapshot):
    for t in snapshot.trials:
        c = split_criteria(t.criteria_text)
        assert c.inclusion, t.nct_id
