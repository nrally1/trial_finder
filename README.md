# Clinical Trial Finder

Describe a patient's situation in plain words. The app turns that into structured
criteria, searches recruiting trials on [ClinicalTrials.gov](https://clinicaltrials.gov),
checks each trial's eligibility rules, and explains the result in simple language.

> **Not medical advice.** This project gives general information only. Each study team
> decides who can join a trial. Anyone using it should talk with their doctor first.
> The app stores no patient data: a description is used for one request and then discarded.

**Example.** Input: *"My dad is 78 and was diagnosed with Alzheimer's. We live in New Jersey."*

The app reads that as *78 years old; male; Alzheimer's disease; New Jersey, United States*,
then returns ranked trials. Each one has a verdict and a checklist:

```
Likely a fit: Study to Test Effects and Safety of RO7568282 in Early Symptomatic Alzheimer's Disease
  ✓ Open to new people: The trial is currently looking for participants.
  ✓ Condition: The trial studies Alzheimer's disease.
  ✓ Age: The trial accepts ages 50 to 90, and you're 78.
  ✓ Sex: The trial is open to all sexes.
  i Location: No sites in New Jersey, but there are sites in ...
  ▸ What the trial asks for, in plain words (inclusion and exclusion, jargon explained)
```

## What it shows

| Skill area | Where to look |
|---|---|
| Full-stack | FastAPI backend, dependency-free web page, Docker image, free-tier deploy config, CI |
| AI engineering | LLM parser with a strict JSON schema (tool use), safe fallback, provider behind an interface |
| Data / ML | Hand-labelled eval set; parsing, retrieval and matching measured separately |

## Architecture

```mermaid
flowchart LR
    U[Plain-language description] --> P{Parser}
    P -->|ANTHROPIC_API_KEY set| L[LLM parser<br/>Claude + JSON schema]
    P -->|default, free| R[Rule-based parser<br/>regex + word lists]
    L -. on any error .-> R
    L --> PP[PatientProfile]
    R --> PP
    PP --> S[Search<br/>ClinicalTrials.gov API v2]
    S -. if unreachable .-> SN[Saved snapshot<br/>same API v2 shape]
    S --> M[Matcher<br/>status, condition, age, sex,<br/>pregnancy, location]
    SN --> M
    M --> E[Plain-language checklist<br/>+ simplified criteria]
    E --> UI[Web page]
```

| File | Job |
|---|---|
| `app/trialfinder/profile.py` | `PatientProfile`, the one typed model every step shares |
| `app/trialfinder/parsing.py` | `RuleBasedParser` and `LLMParser`, same interface |
| `app/trialfinder/ctgov.py` | Live API client, snapshot client, `Trial` model |
| `app/trialfinder/criteria.py` | Splits free-text criteria into inclusion and exclusion, rewrites jargon |
| `app/trialfinder/matching.py` | One check per rule, each with a plain-words reason, then a verdict |
| `app/trialfinder/api.py` | `POST /api/match`, `GET /api/health`, serves the page |
| `app/trialfinder/static/` | The web page (plain HTML, CSS, JS; no build step) |
| `eval/` | Labelled cases and the scoring script |

### Design choices

- **Two parsers behind one interface.** The rule-based parser is free, offline and
  deterministic, so the app and CI run with no API key. The LLM parser handles phrasing that
  word lists miss (other languages, "my grandmother (91)"), and falls back to the rules on any error.
- **Structured output, not free text.** The LLM must call a tool whose input schema is generated from
  `PatientProfile`, so its output is validated by Pydantic before anything else sees it.
- **Three verdicts, not a score.** *Likely* (every rule passed), *possible* (nothing ruled it out,
  something unknown), *unlikely* (a stated fact breaks a rule). A missing fact never rules a
  trial out, because a false "no" costs a patient more than a false "maybe".
- **Location is a note, never a failure.** Distance is a practical question, not an eligibility rule.
- **Every check explains itself.** Each verdict comes with the reasons, so a user can see why.
- **Privacy by default.** No database, no logging of descriptions, no access log.

## Evaluation

`eval/cases.json` holds 26 hand-written descriptions, each with the expected profile and a label
for every trial in the snapshot for that condition (104 patient-trial pairs). Labels were written
by hand from each trial's age, sex and pregnancy rules. Six cases are deliberately hard
(Spanish, abbreviations, ages in brackets) to show where rules stop working.

```bash
python eval/run_eval.py                # rule-based parser
python eval/run_eval.py --parser llm   # Claude parser (needs ANTHROPIC_API_KEY)
```

Results with the rule-based parser (from `eval/results-rules.md`):

| Measure | Score |
|---|---|
| Parsing, all fields | 97% |
| Retrieval recall | 96% |
| Matching, matcher alone (expected profile) | 100% accuracy |
| Matching, end to end (parsed profile) | 97% accuracy, 95% precision, 100% recall |

All end-to-end errors trace back to parsing misses on the hard cases, which is exactly the gap the LLM
parser is there to close. The matcher scores 100% because the labels cover the same structured rules it
checks; free-text criteria (lab values, prior treatments) are outside what the labels test.

## Run it

```bash
pip install -r requirements-dev.txt
PYTHONPATH=app uvicorn trialfinder.api:app --reload    # http://localhost:8000
pytest -q                                              # 34 tests
```

| Setting | Effect |
|---|---|
| `ANTHROPIC_API_KEY` | Optional. Turns on the LLM parser. |
| `TRIAL_FINDER_MODEL` | Optional. Which Claude model the parser uses. |
| `TRIAL_FINDER_DATA=snapshot` | Use the saved snapshot instead of the live API. |

## Deploy for free

The repo includes a `Dockerfile` and a `render.yaml`. On [Render](https://render.com)'s free tier:
New, then Blueprint, then pick this repo. It also runs as a Docker Space on Hugging Face.

## Data

Trial data comes from the public ClinicalTrials.gov API v2. `data/snapshot/trials.json` holds 24
recruiting trials across six conditions (saved 2026-12-13) for tests, the eval set and offline use.
`python scripts/refresh_snapshot.py` updates it from the live API.

## Limitations and next steps

- Free-text criteria such as lab values and prior treatments are shown in plain words but not checked.
  Next step: have the LLM extract those rules per trial and evaluate them against the profile.
- Location matching is by state or country; distance by ZIP code would need a geocoder.
- Grow the eval set and add an LLM-parser results column.

## License

MIT, see `LICENSE`.
