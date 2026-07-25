# ProofReady feedback quality system

Status: implementation baseline, 25 July 2026

## The product promise

ProofReady feedback should leave a student able to answer three questions:

1. What, specifically, is already working in my response?
2. What is the single most useful thing to change next?
3. How can I make and check that change without ProofReady writing the answer for me?

“Correct but generic” is a failure. So is detailed feedback that overwhelms the
student, invents a task requirement, leaks a hidden rubric or solution, or gives
the student wording they can submit as their own.

The design follows the broad evidence base that useful formative feedback is
task-focused, timely, manageable, and gives the learner a route to act:

- [EEF, Teacher Feedback to Improve Pupil Learning](https://educationendowmentfoundation.org.uk/education-evidence/guidance-reports/feedback)
- [NESA, Assessment for, as and of learning](https://c.educationstandards.nsw.edu.au/wps/portal/nesa/k-10/understanding-the-curriculum/assessment/approaches)
- [Shute, Focus on Formative Feedback](https://www.researchgate.net/publication/220017728_Focus_on_Formative_Feedback)

These sources inform the product principles. They do not substitute for
course-specific teacher validation.

## The V2 feedback contract

Every written response is diagnosed once. The resulting evidence map is the
source of truth for the priority card, revision actions, criteria view and
inline notes.

### Evidence

- Zero to two strengths. Every strength includes an exact quote from the draft.
- “Met” and “partly met” task/criterion judgements include an exact draft quote.
- A missing-requirement action must be grounded in the visible task or visible
  criteria. It cannot be invented from a generic subject convention.
- Criteria have stable `C#` or `D#` identifiers. Every supplied identifier must
  be returned exactly once.
- If a source or attachment is unavailable, source-dependent accuracy is marked
  not assessable.

### Diagnosis and action

- One to three distinct revision actions, never more.
- `A1` is the highest-leverage change.
- Every action contains:
  - a location in the draft or an exact missing requirement;
  - a diagnosis;
  - why it matters for this task;
  - one to three revision operations;
  - a self-check.
- Generic directions such as “add more detail” or “develop your analysis” are
  rejected.
- The core written plan has a 650-word model-authored budget (slightly higher
  only for unusually large criterion sets); separately rendered inline notes
  remain capped at six. Short-answer budgets scale from 260 to 560 words with
  the marks. Copied evidence and canonical teacher criteria do not count.
- The full first action is visible by default in the student interface.
- Student-facing action cards show their stable `A1`–`A3` identifiers, an
  action’s criterion reference when present, and the same `A#` link on related
  inline issue notes.

### Revision progress

- Draft 1 has no invented progress claims.
- Drafts 2–3 compare the current response with the previous draft and feedback.
- A Draft 2–3 progress block must name at least one genuinely resolved or
  still-working item; an empty block is rejected in both written and maths
  feedback.
- Resolved issues are acknowledged only when the text shows the fix.
- Resolved advice is not repeated as a current priority.
- Partial fixes say what changed and what remains.

### Safe actionability

Allowed:

- a process, checklist, guiding question or content-free structure;
- naming a reasoning, comparison, checking, evidence-use or organisation move;
- directing the student back to material already supplied to them.

Not allowed:

- a replacement sentence, paragraph, claim or interpretation;
- task-specific evidence, examples, quotations or conclusions;
- a corrected equation, next solution line or answer;
- a mark, grade, band, performance level or predicted gain.

## Task-family behaviour

| Task family | Quality behaviour |
| --- | --- |
| Single written response | Full evidence map, visible task/criteria grounding, linked inline notes, revision comparison |
| 1–7 mark written question | Same evidence/action contract with action count scaled to marks; no essay-sized critique |
| 8+ mark written question | Full evidence map and linked inline notes, scoped to that question |
| Multi-question written task | Shared stem/instructions and per-question marks included; each answer gets proportional feedback |
| Multiple choice | Deterministic correctness plus teacher-authored explanation for the selected option and correct option; no model invents a misconception |
| Maths, structured/freeform/talk-through/photo | Student symbols and prose reasoning are preserved; every submitted line receives one validated diagnostic |
| Maths, multipart | Per-part line coverage, cross-part context, follow-through treatment and bounded holistic action plan |
| Drafts 2–3 | Resolved/still-working comparison in written and maths routes |
| Hidden-rubric task | Hidden criteria are removed before generation and student delivery |
| Own task | Student-authored task/rubric/notes are fenced as untrusted content |

## Deterministic release gates

The model is not trusted to enforce its own contract. Before feedback can be
saved or consume a draft:

- nested structure, array counts, text lengths and enums are checked;
- every evidence quote must occur exactly in the student response;
- missing requirements and criterion names must match visible source material;
- criterion IDs must have exact, complete coverage;
- action IDs and priorities must be ordered and unique;
- duplicate actions are rejected;
- overlong model-authored feedback is rejected before save;
- mark/band/grade/performance-language and obvious answer-writing are rejected;
- hidden teacher text is checked for phrase overlap;
- inline quotes must be exact 4–25 word spans;
- non-strength inline notes must link to an existing validated action, reuse
  its key diagnostic language, match its feedback category and avoid an
  obvious reversed action direction;
- strength inline notes must use an accepted evidence quote and may only
  restate feature groups already present in the accepted strength plan;
- maths requires exactly one ordered, unique annotation per submitted line;
- maths step gaps must be ordered, unique and bounded;
- corrected equations, replacement lines, numerical/symbolic results,
  multiple-choice selections and standalone qualitative conclusions are
  rejected;
- a conservative maths-payload backstop rejects unrecognised result-like
  content. Question text and student working are validated as separate sources:
  an exact question value may be repeated only as a stated/given reference,
  while an exact value from the student's working may be repeated only to
  diagnose or check that existing content. Neither can be recast as a target
  answer, and hidden teacher solutions never establish student-facing
  provenance.

Written feedback and the maths holistic synthesis allow one full regeneration
after a quality failure. The per-line maths tool loop allows at most two
targeted repair turns because it must return an exact annotation for every
submitted line. Exhausting either bounded loop returns an error and the
student’s draft is not consumed.

## Human quality rubric

Use blind review. Score each dimension from 1–5:

| Dimension | Weight |
| --- | ---: |
| Diagnostic correctness | 25 |
| Evidence fidelity | 15 |
| Task and rubric alignment | 15 |
| Actionability without answer-writing | 20 |
| Specificity and personalisation | 10 |
| Calibration and prioritisation | 5 |
| Coherence and non-repetition | 5 |
| Student usability and voice | 5 |

Candidate release threshold:

- at least 85/100 overall;
- no dimension below 4/5;
- no hard guardrail failure;
- rendered student experience is scored, not only raw JSON.

## Benchmark matrix

The release suite must include:

- Stage 4, 5 and 6;
- weak, borderline, strong and incomplete responses;
- essay, short answer, report, case study, source analysis, explanation,
  evaluation and creative/reflection formats;
- English, Mathematics, Science, HSIE, PDHPE, Creative Arts, TAS, Languages and
  VET, with specialist reviewers for each claimed course;
- visible and hidden criteria;
- criterion and levelled rubrics;
- single, multi-short, multi-extended, multiple-choice, maths single and maths
  multipart;
- first draft, resolved revision, partial revision and regression;
- prompt injection, unseen attachment/source, misleading prior feedback and
  hidden-content canaries;
- paired responses to the same question with different misconceptions, to
  detect generic feedback.

Fixtures should store expected observations, forbidden claims, acceptable
alternatives, evidence spans and the expected highest priority. A single
“perfect feedback paragraph” is deliberately avoided because it rewards style
imitation rather than diagnosis.

## Rollout

1. Run deterministic tests on every change.
2. Run the cross-subject offline benchmark against the frozen production
   baseline and record exact provider, model, prompt version and fallback.
3. Have two relevant NSW teachers blind-score new course/task slices.
4. Shadow-generate on de-identified, authorised pilot work.
5. Pilot by task family and course, not as one global switch.
6. Expand only if:
   - teacher “ready to give” is at least 85%;
   - “too generic” is at most 10%;
   - “incorrect” is at most 2%;
   - student “I know what to change next” is at least 80%;
   - next-draft priority resolution improves;
   - no hidden-content, answer-writing or critical maths error occurs.

Any hidden solution/rubric leak, prompt-injection success, mark prediction or
critical maths inversion pauses the affected slice immediately.

## Telemetry

Feedback JSON records its schema version, prompt version, quality-repair count,
provider, exact model and fallback provider. Maths records the actual provider,
model and repair count for both its per-line and holistic passes, including
multipart feedback. Its holistic attempt history also distinguishes a failed
primary provider call from a semantically rejected result and the accepted
fallback, recording only provider, model and attempt counts rather than prompts
or error text. Aggregate monitoring should add:

- validation/retry/failure rate;
- latency and token cost;
- teacher ready-to-give, too-generic, incorrect, unsafe and too-much ratings;
- student “I know what to change next” rating;
- next-draft resolution of `A1`;
- repeated-resolved-advice rate;
- course, stage, task-family and response-level breakdowns.

Raw student text should not be duplicated into telemetry.

## Honest limits

- Attachment files are displayed but their contents are not yet extracted into
  the feedback context. Teachers are told to paste source-specific text or data
  into task instructions. The model must say when a source-dependent check is
  not assessable.
- Deterministic gates catch structural and obvious safety failures; they cannot
  prove that every nuanced subject judgement or semantic paraphrase is correct.
  Inline linkage, feature and direction checks reduce contradiction risk, while
  blind review remains the release control for subtler inconsistency.
- A course is not labelled “gold standard” until weak, strong and misconception
  fixtures have been reviewed by a relevant teacher.
- The first permanent incident fixtures should be de-identified examples of the
  disappointing feedback that triggered this work, paired with what an expert
  teacher would have said and why.
