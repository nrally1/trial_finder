from types import SimpleNamespace

import pytest

from trialfinder.parsing import LLMParser, RuleBasedParser, find_conditions

parse = RuleBasedParser().parse


@pytest.mark.parametrize("text, age", [
    ("I'm a 55 year old woman", 55),
    ("72 yo man", 72),
    ("34F, breast cancer", 34),
    ("My son is 16", 16),
    ("my husband, 62, has CHF", 62),
    ("HbA1c is 8.2 and I have diabetes", None),
])
def test_age(text, age):
    assert parse(text).age == age


@pytest.mark.parametrize("text, sex", [
    ("I'm a woman with asthma", "female"),
    ("68 year old male", "male"),
    ("My dad has Alzheimer's", "male"),
    ("34F", "female"),
    ("I have asthma", None),
])
def test_sex(text, sex):
    assert parse(text).sex == sex


def test_pregnancy_and_negation():
    assert parse("currently pregnant").pregnant is True
    assert parse("I'm not pregnant").pregnant is False
    assert parse("I have asthma").pregnant is None


def test_conditions_use_synonyms_and_default_diabetes_to_type_2():
    assert find_conditions("congestive heart failure") == ["heart failure"]
    assert find_conditions("memory loss") == ["alzheimer's disease"]
    assert find_conditions("I have diabetes") == ["type 2 diabetes"]
    assert find_conditions("type 1 diabetes") == ["type 1 diabetes"]


def test_location():
    p = parse("near Austin, TX")
    assert (p.city, p.state, p.country) == ("Austin", "Texas", "United States")
    assert parse("we live in Ohio").state == "Ohio"
    assert parse("living in France").country == "France"
    assert parse("can you help us").country is None  # lowercase "us" is a pronoun


class FakeClient:
    def __init__(self, payload=None, error=None):
        self.payload, self.error = payload, error
        self.messages = self

    def create(self, **kwargs):
        if self.error:
            raise self.error
        return SimpleNamespace(content=[SimpleNamespace(type="tool_use", input=self.payload)])


def test_llm_parser_normalises_conditions():
    client = FakeClient({"conditions": ["Breast Carcinoma"], "age": 50, "sex": "female", "country": "Mexico"})
    profile = LLMParser(client=client).parse("Mi esposa tiene cáncer de mama")
    assert profile.conditions == ["breast cancer"]
    assert profile.age == 50 and profile.country == "Mexico"


def test_llm_parser_falls_back_to_rules_on_error():
    profile = LLMParser(client=FakeClient(error=RuntimeError("no network"))).parse("45 year old with asthma")
    assert profile.conditions == ["asthma"] and profile.age == 45
