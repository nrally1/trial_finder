# Talking through this project

A short guide for explaining the project in an interview.

**The problem.** Patients find trials through a search box built for researchers. The
eligibility text is long and full of jargon, so people can't tell whether a trial fits them.

**The approach, one step at a time.**
1. *Understand the person.* Turn free text into a typed `PatientProfile` (age, sex,
   conditions, pregnancy, location). Rules handle the common phrasings for free; an LLM
   with a JSON schema handles the rest, and falls back to the rules if it fails.
2. *Find candidates.* One call to the ClinicalTrials.gov API v2, filtered to recruiting
   trials for the condition and place. A saved snapshot keeps the app working offline.
3. *Check the rules.* Each rule is a small function that returns pass, fail or unknown with
   a reason in plain words. Unknown never becomes "no".
4. *Explain.* Show the checklist and the trial's own criteria with jargon rewritten.

**How I know it works.** 26 hand-labelled cases (104 patient-trial pairs), scored in three
layers so each error can be traced: parsing, retrieval and matching. CI runs the tests and
the eval on every push.

**Trade-offs I'd mention.**
- Why rules *and* an LLM: cost, latency, determinism in CI, and graceful failure.
- Why "possible" exists: a false "no" can cost a patient a trial; a false "maybe" costs a phone call.
- What's not checked yet: lab values and prior treatments in free text. Next step is LLM
  extraction of those rules per trial, with its own labelled eval.

**Questions to expect.** How would you scale it (cache API results, queue LLM calls)?
How would you handle privacy (no storage today; if accounts were added, encrypt and keep the minimum)?
How do you stop the LLM making things up (schema validation, "never guess" instruction, rules fallback, eval)?
