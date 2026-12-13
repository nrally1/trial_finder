import httpx

from trialfinder.ctgov import CtGovClient, Trial, parse_age
from trialfinder.profile import PatientProfile


def test_parse_age():
    assert parse_age("18 Years") == 18
    assert parse_age("6 Months") == 0.5
    assert parse_age(None) is None and parse_age("N/A") is None


def test_build_params():
    p = PatientProfile(conditions=["asthma"], state="Ohio", country="United States")
    params = CtGovClient(http=httpx.Client()).build_params(p, 20)
    assert params["query.cond"] == '"asthma"' and params["query.locn"] == "Ohio"
    assert "RECRUITING" in params["filter.overallStatus"]


def test_live_search_parses_api_v2_shape(snapshot):
    raw = {"studies": [{"protocolSection": {
        "identificationModule": {"nctId": "NCT00000001", "briefTitle": "Asthma study"},
        "statusModule": {"overallStatus": "RECRUITING"},
        "conditionsModule": {"conditions": ["Asthma"]},
        "eligibilityModule": {"sex": "ALL", "minimumAge": "12 Years"}}}]}

    def handler(request):
        assert request.url.params["query.cond"] == '"asthma"'
        return httpx.Response(200, json=raw)

    client = CtGovClient(http=httpx.Client(transport=httpx.MockTransport(handler)))
    trials = client.search(PatientProfile(conditions=["asthma"]))
    assert [t.nct_id for t in trials] == ["NCT00000001"] and trials[0].min_age == 12


def test_snapshot_trials_are_well_formed(snapshot):
    assert len(snapshot.trials) == 24
    for t in snapshot.trials:
        assert isinstance(t, Trial) and t.nct_id.startswith("NCT") and t.criteria_text
