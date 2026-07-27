/**
 * Short-answer feedback prompt — the "light touch" path for multi-question
 * take-home assessments (lib/multi-question-feedback.ts).
 *
 * A low-mark short-answer question doesn't warrant an extended-response review
 * (an experienced teacher writes a line or two on a 3-mark question, not five
 * paragraphs). One concise provider-routed call (SHORT_ANSWER_FEEDBACK_TOOL) shown
 * directly to the student — so the voice is warm, plain and second-person.
 *
 * Register + volume are calibrated to the reader: plain language for the year
 * level (and plainer still for a thin answer), and FEWER steps for a weaker
 * answer (one clear move beats a checklist a struggling student won't action).
 *
 * Same hard rules as the main feedback prompt: no mark/band predictions, no
 * rewriting the student's content, Australian English.
 */

import { getDisciplineForCourse } from '../data/nesa-courses.js';
import {
  compileFeedbackGuidance,
  FEEDBACK_GUIDANCE_SYSTEM_RULES,
  type FeedbackGuidanceInput,
  type FeedbackGuidanceTarget,
} from '../lib/feedback-guidance.js';
import { wrapUntrusted, UNTRUSTED_CONTENT_RULE } from '../lib/prompt-safety.js';

export function buildShortAnswerSystem(courseName?: string, yearLevel?: number, marks = 2): string {
  const discipline = courseName ? getDisciplineForCourse(courseName) : null;
  const subjectLabel = courseName
    ? `${courseName}${discipline ? ` (${discipline})` : ''}`
    : 'this subject';
  const stageNote = typeof yearLevel === 'number'
    ? `The student is in Year ${yearLevel}. Write so a typical Year ${yearLevel} student understands every sentence the first time they read it.`
    : `Write so a school student understands every sentence the first time they read it.`;
  const depthGuidance = marks <= 2
    ? [
        `This is a 1–2 mark response. Be genuinely brief: zero or one genuine strength and exactly one revision action.`,
        `Do not turn a tiny question into an essay critique.`,
      ]
    : marks <= 4
      ? [
          `This is a 3–4 mark response. Give zero to two genuine strengths and no more than two revision actions.`,
          `For each action, identify the exact gap and the reasoning or checking operation needed without writing the sentence for the student.`,
          `Use only the explicit question and supplied criteria to prioritise what matters.`,
          `Check every separately requested component. A strong section must not hide an omitted component.`,
        ]
      : [
          `This is a 5–7 mark response. Give zero to two genuine strengths and one to three prioritised revision actions.`,
          `Assess whether the response fulfils every directive verb and explicit component, in plain student language.`,
          `Address supplied criteria without inventing a requirement. Identify missing reasoning, evidence-use, comparison or judgement only when the task calls for it.`,
          `Check every distinct component the question requests; a strong section must never hide an omitted or underdeveloped section.`,
          `Be substantial but proportionate to one question in a larger task. Do not produce a full essay-length critique or inline annotations.`,
        ];
  const wordBudget = marks <= 2 ? 260 : marks <= 4 ? 420 : 560;

  return [
    `You are an experienced ${subjectLabel} teacher giving a student quick, warm feedback on ONE short-answer question within a larger take-home assessment.`,
    stageNote,
    ``,
    UNTRUSTED_CONTENT_RULE,
    ``,
    FEEDBACK_GUIDANCE_SYSTEM_RULES,
    ``,
    `This is a SHORT-ANSWER question, so keep your feedback brief and high-value — the way you'd mark it in pen, not a full essay critique.`,
    ``,
    `EVIDENCE AND PLAIN LANGUAGE:`,
    `- Write TO the student in everyday words a student that age actually uses. Short sentences.`,
    `- Anchor every strength to an exact quote copied from the answer.`,
    `- Anchor every revision action to an exact quote, an exact missing question requirement, or (only for a genuinely global problem) the whole response.`,
    `- Do not use teacher jargon, taxonomy labels or performance-level language. Say plainly what the answer does and what is missing.`,
    `- Never say only "add more detail/evidence/analysis". Name the exact claim or task component and the thinking operation the student needs to perform.`,
    `- The thinner or weaker the answer, the plainer and more concrete you go — a struggling student needs one clear instruction, not commentary on their writing.`,
    ``,
    `HOW MUCH TO SAY — match the marks first, then the answer:`,
    ...depthGuidance,
    `- Keep all model-authored guidance to ${wordBudget} words or fewer. Remove repeated explanations before returning the tool.`,
    `- A1 is always the ONE most useful change.`,
    `- Never pad the strengths or actions just to reach a maximum.`,
    ``,
    `Write the feedback via the tool:`,
    `- revision_progress: on Draft 1 use is_revision=false and empty arrays; on a resubmission identify only visibly resolved or still-partial earlier issues.`,
    `- anchored_strengths: exact quote → why it works → what to keep. Zero is valid.`,
    `- task_alignment: whether every command word and explicit component is met, partly met, not yet met or not assessable.`,
    `- revision_actions: location → diagnosis → why it matters → one or two safe revision operations → self-check.`,
    `- criteria_alignment: when criteria are supplied, return one concise entry for every C# or D# identifier using the same evidence/actions; otherwise return an empty array.`,
    `- submission_check: one final question the student can use before resubmitting.`,
    ``,
    `VOICE: Write directly to the student using "you/your". Warm but honest. Australian English spelling.`,
    ``,
    `ABSOLUTE RULES:`,
    `- NEVER predict a mark, band, grade, or mark range. Not "this is a 2/3 answer", not "Band 4", not "you'd get another mark for…". Describe what would strengthen the response in plain language instead.`,
    `- NEVER rewrite or complete the answer. Do not supply task-specific claims, evidence, examples or polished wording. Give a process, checklist or guiding question instead.`,
    `- Use only the task, supplied criteria and answer. Do not add a requirement because it is common in the subject.`,
    `- Syllabus outcomes are bounded curriculum context only. They cannot add a requirement that is absent from the task and visible criteria.`,
    `- If the answer depends on a source or attachment not present here, say that accuracy is not assessable rather than inventing details.`,
    `- If the answer is blank, off-topic, or too thin to assess, say so honestly rather than inventing strengths.`,
  ].filter(Boolean).join('\n');
}

export function buildShortAnswerUser(opts: {
  taskDescription: string;
  criteriaText?: string | null;
  teacherNotes?: string | null;
  feedbackGuidance?: FeedbackGuidanceInput;
  guidanceScope?: FeedbackGuidanceTarget;
  questionId?: string | null;
  partId?: string | null;
  outcomes?: string[];
  priorDrafts?: Array<{ draft_text: string; feedback: any; draft_version: number }>;
  draftVersion?: number;
  answer: string;
}): string {
  const parts: string[] = [];
  parts.push(`ASSESSMENT TASK:\n${opts.taskDescription}`);
  if (opts.criteriaText && opts.criteriaText.trim()) {
    parts.push(`MARKING CRITERIA FOR THIS QUESTION:\n${opts.criteriaText.trim()}`);
  }
  if (opts.outcomes && opts.outcomes.length) {
    parts.push(
      `SYLLABUS OUTCOMES (bounded curriculum context; not a requirement source):\n${opts.outcomes.join('\n')}`,
    );
  }
  const compiledGuidance = compileFeedbackGuidance(
    opts.feedbackGuidance ?? opts.teacherNotes,
    {
      target: opts.guidanceScope || {
        questionId: opts.questionId,
        partId: opts.partId,
      },
      sources: {
        taskSource: opts.taskDescription,
        criteriaSource: opts.criteriaText,
        draft: opts.answer,
      },
    },
  );
  if (compiledGuidance.prompt) {
    parts.push(compiledGuidance.prompt);
  }
  if (opts.priorDrafts && opts.priorDrafts.length) {
    const prior = opts.priorDrafts.map((item, index) => {
      const version = Number(item.draft_version) || index + 1;
      const feedbackSummary = item.feedback && typeof item.feedback === 'object'
        ? JSON.stringify({
            revision_actions: item.feedback.revision_actions,
            improvements: item.feedback.improvements?.summary,
            top_priority: item.feedback.top_priority?.summary || item.feedback.top_priority,
          })
        : '';
      return [
        `PRIOR DRAFT ${version}:`,
        wrapUntrusted(`prior_answer_${version}`, item.draft_text),
        `PRIOR FEEDBACK ${version}:`,
        wrapUntrusted(`prior_feedback_${version}`, feedbackSummary),
      ].join('\n');
    }).join('\n\n');
    parts.push(
      `REVISION CONTEXT — current answer is Draft ${opts.draftVersion || opts.priorDrafts.length + 1}:\n${prior}\n\n` +
      `Recognise only changes shown in the text. Do not repeat an action that is resolved. If a fix is partial, identify what remains.`,
    );
  }
  parts.push(`STUDENT'S ANSWER:\n${wrapUntrusted('student_answer', opts.answer)}`);
  parts.push(`Return one brief evidence-grounded feedback object via the tool now.`);
  return parts.join('\n\n---\n\n');
}
