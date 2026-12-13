"""Score the trial finder on hand-labelled cases.

Usage:
    python eval/run_eval.py                 # rule-based parser (free, offline)
    python eval/run_eval.py --parser llm    # Claude parser (needs ANTHROPIC_API_KEY)

Three things are measured, so you can see where errors come from:

1. Parsing: for each field, how often the parsed profile equals the expected one.
2. Retrieval: of the labelled trials, how many the search returned (recall@40).
3. Matching: "eligible" vs "ineligible" per (case, trial) pair. A verdict of
   "likely" or "possible" counts as a predicted "eligible". This is scored twice:
   with the expected profile (the matcher on its own) and with the parsed profile
   (the whole pipeline end to end).
"""
from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

PROTO = Path(__file__).resolve().parents[1]
ROOT = PROTO.parent
sys.path.insert(0, str(PROTO / "app"))

from trialfinder.ctgov import SnapshotClient  # noqa: E402
from trialfinder.matching import match_trial  # noqa: E402
from trialfinder.parsing import LLMParser, RuleBasedParser  # noqa: E402
from trialfinder.profile import PatientProfile  # noqa: E402

FIELDS = ["conditions", "age", "sex", "pregnant", "state", "country"]


def field_equal(name: str, got, want) -> bool:
    if name == "conditions":
        return set(got or []) == set(want or [])
    return got == want


def confusion(pairs: list[tuple[str, str]]) -> dict:
    tp = sum(p == "eligible" and g == "eligible" for p, g in pairs)
    fp = sum(p == "eligible" and g == "ineligible" for p, g in pairs)
    fn = sum(p == "ineligible" and g == "eligible" for p, g in pairs)
    tn = sum(p == "ineligible" and g == "ineligible" for p, g in pairs)
    n = len(pairs) or 1
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    return {"pairs": len(pairs), "accuracy": (tp + tn) / n, "precision": precision, "recall": recall,
            "tp": tp, "fp": fp, "fn": fn, "tn": tn}


def run(parser_name: str) -> dict:
    cases = json.loads((ROOT / "eval" / "cases.json").read_text())["cases"]
    source = SnapshotClient()
    by_id = {t.nct_id: t for t in source.trials}
    parser = LLMParser() if parser_name == "llm" else RuleBasedParser()

    field_hits = {f: 0 for f in FIELDS}
    retrieved = labelled = 0
    gold_pairs, e2e_pairs, misses = [], [], []

    for case in cases:
        expected = PatientProfile.model_validate(case["expected"])
        parsed = parser.parse(case["text"])
        for f in FIELDS:
            ok = field_equal(f, getattr(parsed, f), getattr(expected, f))
            field_hits[f] += ok
            if not ok:
                misses.append(f"{case['id']}: {f} expected {getattr(expected, f)!r}, got {getattr(parsed, f)!r}")

        found = {t.nct_id for t in source.search(parsed, limit=40)}
        for nct_id, gold in case["labels"].items():
            labelled += 1
            retrieved += nct_id in found
            trial = by_id[nct_id]
            for profile, bucket in ((expected, gold_pairs), (parsed, e2e_pairs)):
                verdict = match_trial(profile, trial).verdict
                bucket.append(("ineligible" if verdict == "unlikely" else "eligible", gold))

    n = len(cases)
    return {
        "parser": parser_name,
        "cases": n,
        "parsing": {f: round(field_hits[f] / n, 3) for f in FIELDS},
        "parsing_all_fields": round(sum(field_hits.values()) / (n * len(FIELDS)), 3),
        "retrieval_recall": round(retrieved / labelled, 3),
        "matching_with_expected_profile": confusion(gold_pairs),
        "matching_end_to_end": confusion(e2e_pairs),
        "parse_misses": misses,
    }


def to_markdown(r: dict) -> str:
    def row(name, m):
        return (f"| {name} | {m['pairs']} | {m['accuracy']:.0%} | {m['precision']:.0%} | "
                f"{m['recall']:.0%} |")
    lines = [
        f"## Eval results ({r['parser']} parser, {r['cases']} cases)",
        "",
        "| Parsing field | Accuracy |", "|---|---|",
        *[f"| {f} | {v:.0%} |" for f, v in r["parsing"].items()],
        f"| **all fields** | **{r['parsing_all_fields']:.0%}** |",
        "",
        f"Retrieval recall (labelled trials returned by search): **{r['retrieval_recall']:.0%}**",
        "",
        "| Matching | Pairs | Accuracy | Precision | Recall |", "|---|---|---|---|---|",
        row("Matcher alone (expected profile)", r["matching_with_expected_profile"]),
        row("End to end (parsed profile)", r["matching_end_to_end"]),
        "",
        "<details><summary>Parsing misses</summary>",
        "",
        *([f"- {m}" for m in r["parse_misses"]] or ["- none"]),
        "",
        "</details>",
    ]
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--parser", choices=["rules", "llm"], default="rules")
    args = ap.parse_args()
    result = run(args.parser)
    out = PROTO / "eval" / f"results-{args.parser}"
    out.with_suffix(".json").write_text(json.dumps(result, indent=1))
    out.with_suffix(".md").write_text(to_markdown(result))
    print(to_markdown(result))
