# Learning from accepted résumé edits: scope and plan

Updated 26 December 2026 with your answers.

**Recommendation.** Do two things, in this order.

1. **Start recording decisions now.** Today the app does not store whether you accepted or rejected a suggestion, erases a decision when you undo it, and keeps the suggestion text only inside Pikku's run history, which the provider work is about to empty. One small table fixes all three and needs no model.
2. **Learn through short written rules that you approve**, not through hidden examples. An agent reads your recorded decisions and proposes rules such as "open bullets with the outcome". Only rules you switch on reach the writer and the reviewer, labelled as preferences and never as facts. Most rules belong to one main résumé.


## Your decisions

| # | Your answer | What we build |
|---|---|---|
| 1 | "show the list of learned rules" | One visible list. A new rule arrives there as a suggestion, switched off, and shapes nothing until you switch it on |
| 2 | "half weight" | As proposed |
| 3 | "yes but that feels like a meta-pattern and should be separated as such" | Two separate lists: rules for one résumé, and **Patterns across résumés**. A pattern is its own entry, never a rule quietly widened |
| 4 | "not until we have more data" | No model run over your old résumés |
| 5 | "it's a different stage in the process... not" | Interviews and replies are not used or shown here |
| 6 | "we will have a lot of data in the next few resumes" | No blind-comparison screen. We measure on the résumés you customize next |
| 7 | "can do if you build it into the comment interface" | Yes. That interface exists: each suggestion already has a reply box, and the reason goes there |
| 8 | "can ship to everyone but... rules should be mostly resume specific... that's maybe what we're preserving here" | A few generic starter rules ship to everyone. Everything else belongs to one main résumé. Your headline preference becomes a rule on your résumé and leaves the shared prompt |

## The idea your last answer points to

A main résumé can only bend so far toward a job before it stops being true or stops sounding like you. So the system mostly learns **what must stay fixed and what may move** in each main résumé:

- **Keep:** wording or facts you keep restoring or refuse to change.
- **May change:** parts you regularly let it tailor, and how far.
- **Style:** how you like changes written.

Every rule is one of these three kinds and belongs to one main résumé and one section.

## What is recorded today

| You do this | Stored | Lost |
|---|---|---|
| A suggestion is made | Text, reason and requirement IDs, only as the workflow run's output, beside the full résumé and posting in its input | Its only home breaks the "no private text in steps" rule. Once fixed, it is gone |
| Accept one | New field text; a dated copy of the previous draft; "field decided in run X" plus a hash | The word "accepted" |
| Reject one | The same "decided" entry, text unchanged | The word "rejected". Telling the two apart means comparing with the run output |
| Accept all or reject all | The same entries, one per field | That it was one click |
| Change it by hand | New text and a dated copy | Any link to the suggestion you were editing. Typed tracked changes live only in a markup file |
| Undo a decision | The entry is deleted | That you decided, then changed your mind |
| Regenerate | Copy resets to the main résumé; one run per field is remembered | Earlier runs' decisions, and suggestions you never opened |
| Submit | Final résumé as one HTML page | The field map and any link to suggestions |
| Never look at it | Nothing | Whether you saw it. Pending suggestions are simply not applied |

**History that exists (counts only).** 202 tracked jobs. 16 have their own résumé copy, with 120 dated snapshots and roughly 100 field differences from the main résumés (an upper bound, since the mains have moved). One résumé generation run with 10 suggestions, and one decision file with 5 decisions. Three jobs have the résumé step ticked, one is submitted, one is interviewing.

## Signals, strongest first

| Signal | Reading | Weight |
|---|---|---|
| You edit a main résumé | Lasting preference, all roles | Strongest |
| You accept, then reword | The final text is what you wanted | Strong |
| You edit a field nobody suggested | Your own initiative | Strong |
| Accept one, after opening it | Approval | Strong |
| Reject one | Dislike, cause unclear without a reason | Medium |
| Accept all, reject all | Possibly unread | Half |
| Undo | Cancels the earlier signal | Kept as history |
| Pending at completion, or regenerated away | Not noticed | None |

## The record to keep

One migration, numbered in the order it lands:

- **Suggestion:** job, run, field, section (headline, summary, bullet), role type, requirement IDs, original text, proposed text, reason, rules in force, provider and model.
- **Event, append-only:** opened, accept, reject with reason, undo, hand edit, superseded, completed, submitted; batch size; text afterwards.
- **Outcome**, at the résumé tick and again at submit: kept as proposed, kept but reworded, or reverted, with the final text.
- **Rule:** text, kind (keep, may change, style), main résumé, section, optional title group, whether it is a cross-résumé pattern, status (suggested, on, off, retired), origin (learned, starter, typed), dates, and the events supporting it.

All in SQLite on this Mac. Workflow steps pass IDs and counts only.

## Approaches

| | A. Examples | B. Rules you approve | C. Both |
|---|---|---|---|
| How | Past before-and-after pairs go into the prompt | An agent proposes rules; approved ones go into the prompt | Rules everywhere, plus examples from the same field and role type |
| Good | Works from the first edit | Readable, editable, no wording leak, small prompt | Captures tone that rules miss |
| Bad | Opaque; copies wording across jobs; drives sameness; an old sentence can pass as a fact | Needs several decisions first; can over-generalise | Most to build and to test |

**Recommend B now, C later** if rules prove not to be enough. A fails "what was learned and why".

**Facts stay safe three ways.** Rules enter the prompt as style preferences, a category the prompt already treats as not factual. A learned rule containing a number, an employer or a job title is refused when saved. A "keep" rule may quote only text already in that main résumé. The reviewer's fact check is unchanged and still blocks a proposal.

## Scope, conflicts, staleness

- **Résumé rules** belong to one main résumé (US or EU today) and one section. They can be narrowed to one of the six title groups the app already has.
- **Patterns across résumés** are listed separately. One is suggested only when the same preference has support in two title groups, and it links to the rules behind it. Switching it on or off never changes those rules.
- **One job cannot make a rule.** A suggestion needs three supporting decisions from two jobs. Accept all counts half and is never enough alone.
- **Conflicts:** your typed rule beats a learned one, a résumé rule beats a pattern, newer beats older. Two decisions against a rule turn it off and ask you.
- **Stale:** unused for 90 days or 20 jobs means re-confirm.

## What you see and control

A Rules page with two lists, this résumé and patterns across résumés: each rule in plain words, where it applies, the decisions behind it with links, when it was last used, and its accept rate. Buttons: edit, on or off, forget (deletes the rule and its link to your decisions), and a master switch. Each suggestion names the rules that shaped it. Deleting a job removes its records and that support.

## Checking that it helps

- For every new résumé, record how many suggestions you kept as proposed, reworded or rejected, and which rules were in force.
- Every fifth new job is written without learned rules and says so, to give a fair comparison.
- The rules list shows both sets of counts side by side. With few résumés these are counts, not proof, and the page says so.
- Rule suggestions start only once there are at least five customized résumés with recorded decisions.

## Failure modes and guards

- **Sameness:** rules govern form, not content. At most 12 active per scope. Track how alike your job copies get.
- **Drift:** nothing activates without you. The baseline jobs show where no-learning would have landed.
- **Reinforcing itself:** an accepted edit written under a rule adds no support for that rule. Only hand edits and baseline-job accepts do.

## Smallest useful first version

Tasks 1 to 4: record decisions and recover past ones. Then task 5: the rules list, where you can also type rules yourself. No model-made rules until enough résumés are recorded.

## Tasks, in order

| # | Task | Files | Check | When |
|---|---|---|---|---|
| 1 | Store suggestions and events | next free migration `resume-learning.sql`, new `packages/functions/src/learning/{learning.schemas,learning-store}.ts`, `functions/editor/resume.function.ts` | Accept, reject, undo, bulk and hand edit each add a row; undo deletes nothing; regenerate marks old rows superseded | After the email checker, before Providers Task 2 |
| 2 | Editor sends action, batch size, opened and reason | `apps/app/src/pages/HomePage.tsx`, `apps/app/src/plate/{PlateWorkspace,Discussion}.tsx`, `job-applier/resume.schemas.ts` | One click and accept-all send different payloads. The reply box offers Wording, Not true, Not relevant and Too long; a reason is saved with the reject, and skipping it still rejects | With 1 |
| 3 | Outcome at tick and at submit | `job-applier/tracker.ts`, `job-applier/submission.ts` | `tracker.test.ts`: kept, reworded, reverted | With 1 |
| 4 | Recover past decisions, no model | new `learning/backfill.ts`, run during import only | Synthetic data: accept and reject recovered by comparing saved drafts with the old run output; anything unclear is stored as unknown; a dry run prints counts and writes nothing | With 1 |
| 5 | Rules list, patterns list, rules in the prompt | `learning/preferences.ts`, new `apps/app/src/pages/Preferences.tsx`, `job-applier/document-model.ts` | With nothing switched on, the prompt equals today's without the headline sentence; only rules for this résumé and section appear; a learned rule with a number, employer or title is refused; a second résumé never sees the first one's rules | Lists any time after 4; prompt after Providers Task 2 |
| 6 | Workflow that suggests rules | `wirings/learning.workflow.ts`, `functions/workflow/learning.function.ts` | Fake provider; steps store IDs and counts only; nothing switches itself on; nothing runs below five résumés | After 5 |
| 7 | Counts with and without rules | `learning/evaluate.ts`, the rules page | Synthetic data gives the expected counts | After 6 |

## Decisions you can strike

- Résumés first; letters later on the same tables.
- Learned rules never edit a main résumé.
- The reviewer sees the same rules as the writer.
- No rule comes from a reject marked "not true".
