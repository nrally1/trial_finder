import httpx
from fastapi.testclient import TestClient

from trialfinder.api import create_app
from trialfinder.ctgov import SnapshotClient
from trialfinder.parsing import RuleBasedParser


class BrokenSource:
    name = "live"

    def search(self, profile, limit=20):
        raise httpx.ConnectError("offline")


def client(source=None):
    return TestClient(create_app(parser=RuleBasedParser(), source=source or SnapshotClient()))


def test_match_returns_ranked_results_and_disclaimer():
    r = client().post("/api/match", json={"description": "I'm a 60 year old man with breast cancer"})
    data = r.json()
    assert r.status_code == 200
    assert "not medical advice" in data["disclaimer"]
    assert data["results"][0]["verdict"] == "likely"
    assert data["understood"].startswith("60 years old")


def test_falls_back_to_snapshot_when_live_api_fails():
    r = client(BrokenSource()).post("/api/match", json={"description": "asthma, 40 years old"})
    assert r.status_code == 200 and r.json()["source"] == "snapshot"


def test_asks_for_a_condition():
    r = client().post("/api/match", json={"description": "I'm 40 and live in Ohio"})
    assert r.status_code == 422


def test_rejects_overlong_input():
    r = client().post("/api/match", json={"description": "x" * 2001})
    assert r.status_code == 422


def test_serves_page_with_notice():
    r = client().get("/")
    assert r.status_code == 200 and "Not medical advice" in r.text
