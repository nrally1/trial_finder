"""Refresh data/snapshot/trials.json from the live ClinicalTrials.gov API.

Keeps the same NCT ids so the hand-labelled eval cases stay valid, and
reports any trial that has stopped recruiting.

    python scripts/refresh_snapshot.py
"""
import json
from datetime import date
from pathlib import Path

import httpx

PATH = Path(__file__).resolve().parents[1] / "data" / "snapshot" / "trials.json"

data = json.loads(PATH.read_text())
ids = [s["protocolSection"]["identificationModule"]["nctId"] for s in data["studies"]]
fresh = []
with httpx.Client(timeout=20) as http:
    for nct_id in ids:
        study = http.get(f"https://clinicaltrials.gov/api/v2/studies/{nct_id}").raise_for_status().json()
        status = study["protocolSection"]["statusModule"]["overallStatus"]
        if status != "RECRUITING":
            print(f"{nct_id} is now {status}")
        fresh.append({"protocolSection": study["protocolSection"]})
data.update(snapshot_date=date.today().isoformat(), studies=fresh)
PATH.write_text(json.dumps(data, indent=1, ensure_ascii=False))
print(f"Saved {len(fresh)} studies")
