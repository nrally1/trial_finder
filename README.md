# Clinical Trial Finder

A web platform where anyone can describe a patient's situation in plain words and get
recruiting clinical trials from [ClinicalTrials.gov](https://clinicaltrials.gov), each with a
plain-language checklist of why it might or might not fit. People can create an account
with a passkey (no password) to get the AI reader and save searches, encrypted.

It runs entirely on Cloudflare's free plan: one Worker, a D1 database, Workers AI and a daily cron.

**Try it: [trial-finder.spatialplatforms.workers.dev](https://trial-finder.spatialplatforms.workers.dev)**

> **Not medical advice.** This project gives general information only. Each study team
> decides who can join a trial. Anyone using it should talk with their doctor first.

**Example.** Input: *"My dad is 78 and has Alzheimer's. We live in New Jersey."*

The app reads that as *78 years old; male; Alzheimer's disease; near New Jersey, United States*,
then returns ranked trials, each with a verdict and a checklist:

```
Likely a fit: Screening Study to Determine Individuals With Potential Trial Eligibility for Alzheimer's Disease Studies
  ✓ Open to new people: The trial is currently looking for participants.
  ✓ Condition: The trial studies Alzheimer's disease.
  ✓ Age: The trial accepts ages 50 to 90, and you're 78.
  ✓ Sex: The trial is open to all sexes.
  ✓ Location: It has 2 site(s) near New Jersey.
  ▸ What the trial asks for, in plain words (inclusion and exclusion, jargon explained)
```

## What it shows

| Skill area | Where to look |
|---|---|
| Full-stack | TypeScript Worker API, D1 (SQLite) schema, passkey accounts, sessions, rate limits, vanilla TS front end, CI |
| Security and privacy | Hand-written WebAuthn verification, AES-GCM encryption at rest, hashed session tokens and IPs, strict CSP, opt-in storage |
| AI engineering | LLM reader with a JSON schema, output validation, daily AI budget, automatic fallback to rules |
| Data / ML | Hand-labelled eval set; parsing, retrieval and matching measured separately, run in CI |

## Architecture

```mermaid
flowchart LR
    U[Browser] -->|POST /api/match| W[Cloudflare Worker]
    W --> A{Signed in and<br/>AI budget left?}
    A -->|yes| L[Workers AI<br/>Llama 3.3 70B, JSON schema]
    A -->|no| R[Rule-based reader<br/>regex + word lists]
    L -. on any error .-> R
    L --> P[Patient profile]
    R --> P
    P --> S[ClinicalTrials.gov API v2<br/>only condition + place sent]
    S -. if unreachable .-> SN[Saved snapshot]
    S --> M[Matcher<br/>status, condition, age, sex,<br/>pregnancy, location]
    SN --> M
    M --> E[Plain-language checklist]
    W <--> D[(D1: users, passkeys,<br/>sessions, encrypted saves,<br/>usage counters)]
    C[Daily cron] --> D
```

| Path | Job |
|---|---|
| `web/src/index.ts` | Router: maps each path to its handler |
| `web/src/routes/` | Handlers: `search.ts` (match flow), `auth.ts` (passkeys), `account.ts` (health details, saved searches, deletion), `events.ts` (analytics) |
| `web/src/http.ts`, `session.ts`, `env.ts` | Responses and security headers, session cookies, Worker bindings |
| `web/src/parse.ts`, `profile.ts`, `vocab.ts` | Rule-based reader |
| `web/src/ai.ts` | AI reader: prompt, JSON schema, validation, fallback |
| `web/src/trials.ts`, `criteria.ts`, `match.ts` | Registry client, criteria simplifier, matcher |
| `web/src/webauthn.ts` | Passkey registration and sign-in checks (CBOR, COSE keys, signatures) |
| `web/src/crypto.ts` | AES-GCM sealing, hashing, tokens |
| `web/src/limits.ts` | Per-account and per-visitor daily limits, cleanup |
| `web/public/` | Pages, styles and the browser script |
| `web/schema.sql` | Database tables |
| `web/test/` | Worker tests (with a fake passkey authenticator) and the eval |
| `eval/cases.json` | Labelled eval cases, shared by both versions |
| `prototype/` | The first version: Python + FastAPI, kept for comparison |

### Design choices

- **Two readers, one profile.** The rule-based reader is free and deterministic, so the app keeps
  working with no AI at all. The AI reader handles phrasing word lists miss (other languages,
  "my grandmother (91)"), and its output is checked field by field before use. Signed-out visitors
  get the rule-based reader; the AI is for accounts, inside a daily budget kept under the free allowance.
- **Three verdicts, not a score.** *Likely* (every rule passed), *possible* (nothing ruled it out,
  something unknown), *unlikely* (a stated fact breaks a rule). A missing fact never rules a trial
  out, because a false "no" costs a patient more than a false "maybe".
- **Location is a note, never a failure.** Distance is a practical question, not an eligibility rule.
- **Users can correct the reading.** "Not right? Fix it" resends an edited profile, so a misread never
  traps anyone.

### Privacy and security

- Descriptions are used for one request and then thrown away, unless a signed-in user ticks
  *Save this search*. Saved searches are encrypted with AES-256-GCM, bound to the user's id.
- Only the condition and place go to ClinicalTrials.gov. Age, sex and the description stay in the Worker.
- Accounts use passkeys, so there are no passwords to leak. Session tokens and visitor IPs are stored
  only as hashes. Users can delete their account and everything in it from the page.
- Strict Content Security Policy, same-origin checks on every write, no third-party scripts.
- The plain-language privacy policy is at `/privacy`.

### Analytics

The site counts its own traffic without cookies or third-party scripts. A small script (`track.js`)
reports page views and named clicks; the Worker adds searches, sign-ups, sign-ins and saves. Only
daily totals are stored in D1. Unique visitors are counted with a keyed hash of IP and browser that
changes every day and is deleted after two days, so no one can be followed across days. Visitors
who send Do Not Track or Global Privacy Control are not counted, and bots are skipped.

The owner dashboard is at `/admin`: visitors, page views, searches and sign-ups by day, plus top
clicks, referrers, countries and devices. Only the account named as owner can open it:

```bash
npx wrangler d1 execute trial-finder --remote --command \
  "INSERT OR REPLACE INTO settings (key, value) SELECT 'owner_user_id', id FROM users WHERE name = '<your account name>'"
```

## Evaluation

`eval/cases.json` holds 26 hand-written descriptions, each with the expected profile and a label
for every snapshot trial for that condition (104 patient-trial pairs). Labels were written by hand
from each trial's age, sex and pregnancy rules. Six cases are deliberately hard (Spanish,
abbreviations, ages in brackets). The TypeScript port scores the same as the Python prototype,
and CI runs the eval on every push.

| Measure (rule-based reader) | Score |
|---|---|
| Parsing, all fields | 97% |
| Retrieval recall | 96% |
| Matching, matcher alone (expected profile) | 100% accuracy |
| Matching, end to end (parsed profile) | 97% accuracy, 95% precision, 100% recall |

Every end-to-end error traces back to parsing misses on the hard cases, which is the gap the AI
reader is there to close. The matcher scores 100% because the labels cover the same structured
rules it checks; free-text criteria (lab values, prior treatments) are outside what the labels test.

## Run it locally

```bash
cd web
npm install
npm test            # 37 tests: worker, passkeys, encryption, limits, eval
npm run typecheck
npm run build       # bundles the worker into dist/
```

## Deploy your own (free)

```bash
cd web
npx wrangler d1 create trial-finder        # put the id in wrangler.jsonc
npx wrangler d1 execute trial-finder --remote --file schema.sql
npx wrangler secret put DATA_KEY           # 32 random bytes, base64url
npm run deploy
```

Or connect the repo in Cloudflare's dashboard (Workers Builds) with `web` as the root directory,
and every push to `main` deploys.

## Data

Trial data comes from the public ClinicalTrials.gov API v2. `data/snapshot/trials.json` holds 24
recruiting trials across six conditions for tests, the eval set and as a fallback when the live API
can't be reached. `python prototype/scripts/refresh_snapshot.py` updates it.

## Limitations and next steps

- Free-text criteria such as lab values and prior treatments are shown in plain words but not checked.
  Next step: have the AI extract those rules per trial and check them against the profile.
- Location matching is by state or country; distance by ZIP code would need a geocoder.
- Grow the eval set and add an AI-reader results column.

## License

MIT, see `LICENSE`.
