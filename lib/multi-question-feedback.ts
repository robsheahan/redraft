/**
 * Per-question feedback engine for multi-question take-home assessments
 * (feedback_task, essay). The orchestration + persistence lives in
 * api/generate-multi-feedback.ts; this module owns the per-question generation
 * and the cross-question skill aggregation, with no DB access.
 *
 * Feedback depth scales to the question's marks (Rob's call, 2026-06):
 *   - 1–2 marks: one genuinely brief pass.
 *   - 3–4 marks: a developed pass with concrete, causal revision guidance.
 *   - 5–7 marks: a substantial one-pass review covering the task verb and
 *     supplied criteria without the cost/noise of full inline annotation.
 *   - EXTENDED      (marks ≥ threshold): one validated diagnostic plan covering
 *     supplied criteria, plus inline annotations linked back to that same plan.
 *
 * Every per-question result also carries a `skill_assessment` (system-only).
 * The endpoint aggregates these PER DIMENSION into one assessment per
 * submission before calling recordSkillSignals once — see aggregateSkillAssessments.
 * (The maths multi-part flow concatenates raw, which can produce duplicate
 * (student, dimension) rows and trip a Postgres upsert cardinality error; we
 * collapse to one signal per dimension instead.)
 */

import type Anthropic from '@anthropic-ai/sdk';
import { buildUserPrompt } from '../prompts/feedback-system.js';
import { buildShortAnswerSystem, buildShortAnswerUser } from '../prompts/multi-question-feedback-system.js';
import {
  acceptedInlineAnnotations,
  generateInlineSuggestions,
  inlinePlanTextsFromFeedback,
  inlineStrengthPlanTextsFromFeedback,
} from './generate-inline-suggestions.js';
import { looksLikeBandRubric, stripBandLabels } from './rubric-detect.js';
import { extractTaskVerbs } from './task-verbs.js';
import { SKILL_LEVELS, LEVEL_VALUE } from '../data/skill-taxonomy.js';
import type { FeedbackQuestion } from './feedback-questions.js';
import { buildWrittenTaskDescription } from './feedback-context.js';
import { generateGoldShortFeedback, generateGoldWrittenFeedback } from './feedback-quality.js';
import {
  addStableCriterionIds,
  formatStructuredRubricForFeedback,
} from './feedback-criteria.js';
import {
  compileFeedbackGuidance,
  type FeedbackGuidanceInput,
} from './feedback-guidance.js';
import {
  extractTeacherTrace,
  type SanitisedTeacherTrace,
} from './feedback-trace.js';

const SONNET = 'claude-sonnet-5';

/**
 * Marks at or above this get the full extended-response treatment; below it,
 * the concise short-answer pass. The single tuning dial for feedback depth /
 * cost. (A future refinement could also bump a long answer to "extended"
 * regardless of marks.)
 */
export const EXTENDED_RESPONSE_MIN_MARKS = 8;

export function shortAnswerMaxTokens(marks: number): number {
  if (marks <= 2) return 900;
  if (marks <= 4) return 1500;
  return 2200;
}

/** Normalised, render-ready feedback for one question. `skill_assessment` is
 *  system-only and is stripped by the endpoint before this is stored/returned. */
export interface QuestionFeedback {
  question_id: string;
  marks: number;
  depth: 'short' | 'extended';
  /** false when generation failed for this question. Any attempted failure
   *  blocks persistence for the whole submission. */
  ok: boolean;
  what_youve_done_well: { summary: string[]; detail?: string[] };
  improvements: { summary: string[]; detail?: string[] };
  top_priority: { summary: string; detail?: string };
  task_verb_check?: { summary: string; detail?: string };
  what_a_strong_response_includes?: { summary: string[] };
  self_check?: string;
  overall?: { summary: string; detail?: string };
  anchored_strengths?: any[];
  revision_actions?: any[];
  task_alignment?: any;
  criteria_alignment?: any[];
  generation?: any;
  criteria_feedback?: Array<{ criterion: string; strengths: string; improvements: string }> | null;
  inline_suggestions?: any[];
  is_band_rubric?: boolean;
  /** System-only — never shown to the student. */
  skill_assessment: any[];
  /** Endpoint-only audit metadata; stripped before student persistence/response. */
  _teacher_trace?: SanitisedTeacherTrace | null;
}

export interface GenerateQuestionFeedbackOpts {
  client?: Anthropic;
  question: FeedbackQuestion;
  answerText: string;
  course: string | null;
  discipline: string | null;
  yearLevel: number | null;
  outcomes: string[];
  outcomeIds?: string[];
  /** Optional instructions/stem shared by every question in the assessment. */
  sharedInstructions?: string | null;
  unavailableAttachmentCount?: number;
  teacherNotes: string | null;
  feedbackGuidance?: FeedbackGuidanceInput;
  taskType: string | null;
  priorDrafts?: Array<{ draft_text: string; feedback: any; draft_version: number }>;
  draftVersion?: number;
  /** buildSystemPrompt(...) — built once and shared across questions (the
   *  ephemeral cache_control block makes a class burst pay one cache write). */
  holisticSystem: string;
  /** Shared skill-profile read for this student/discipline (graduated prompts). */
  readiness: any[];
  /** Logs a per-question generation failure for endpoint diagnostics. */
  onError?: (err: unknown, stage: string) => void;
}

/** An empty student-facing result (blank answer or hard failure). */
function emptyResult(question: FeedbackQuestion, depth: 'short' | 'extended', ok: boolean): QuestionFeedback {
  return {
    question_id: question.id,
    marks: question.marks,
    depth,
    ok,
    what_youve_done_well: { summary: [] },
    improvements: { summary: [], detail: [] },
    top_priority: { summary: '' },
    skill_assessment: [],
  };
}

/**
 * Generate feedback for ONE question. Never throws — on failure it returns a
 * result with `ok: false` and empty feedback. The endpoint rejects the complete
 * request when any attempted question fails, before persistence.
 */
export async function generateQuestionFeedback(opts: GenerateQuestionFeedbackOpts): Promise<QuestionFeedback> {
  const { client, question, answerText } = opts;
  const depth: 'short' | 'extended' = question.marks >= EXTENDED_RESPONSE_MIN_MARKS ? 'extended' : 'short';
  const log = opts.onError || (() => {});
  const taskDescription = buildWrittenTaskDescription({
    course: opts.course,
    sharedInstructions: opts.sharedInstructions,
    question: question.text,
    totalMarks: question.marks,
    taskType: opts.taskType,
    unavailableAttachmentNames: Array.from(
      { length: Math.max(0, opts.unavailableAttachmentCount || 0) },
      (_, index) => `Attachment ${index + 1}`,
    ),
  });
  const rawCriteria = question.criteria_text && question.criteria_text.trim()
    ? question.criteria_text
    : null;
  const structuredCriteria = formatStructuredRubricForFeedback(question.criteria_structured);
  const isBandRubric = structuredCriteria?.kind === 'band' || looksLikeBandRubric(rawCriteria);
  const criteriaCandidate = structuredCriteria?.text
    || (rawCriteria && isBandRubric
      ? stripBandLabels(rawCriteria)
      : rawCriteria);
  const stableCriteria = addStableCriterionIds(
    criteriaCandidate,
    isBandRubric ? 'band' : 'criterion',
  );
  const criteriaForModel = stableCriteria?.text || null;
  const hasCriteria = !!(criteriaForModel && criteriaForModel.trim());
  const guidanceInput = opts.feedbackGuidance ?? opts.teacherNotes;
  const guidanceScope = { questionId: question.id };
  const compiledGuidance = compileFeedbackGuidance(guidanceInput, {
    target: guidanceScope,
    sources: {
      taskSource: taskDescription,
      criteriaSource: criteriaForModel,
      draft: answerText,
    },
  });

  // A blank answer gets an empty (ok) result — no LLM call, mirrors the maths
  // multi-part blank-part behaviour.
  if (!answerText || !answerText.trim()) {
    return emptyResult(question, depth, true);
  }

  if (depth === 'short') {
    // One concise Sonnet call with a lightweight, student-facing tool (no heavy
    // skill_assessment). Haiku proved unreliable here — even with the small tool
    // it intermittently dropped required student fields (improvements /
    // top_priority), so every short question paid a failed Haiku call + a Sonnet
    // retry. Sonnet fills it reliably; one small call is still much cheaper than
    // the extended plan plus inline pass, so the marks-scaling still pays. Short-answer
    // questions don't feed the skill database (thin signal) → skill_assessment [].
    let v: any;
    let qualityAttempts = 0;
    let providerMeta: { provider: string; model: string; fallback_from?: string } | null = null;
    try {
      const generated = await generateGoldShortFeedback({
        client,
        system: buildShortAnswerSystem(opts.course || undefined, opts.yearLevel || undefined, question.marks),
        user: buildShortAnswerUser({
          taskDescription,
          criteriaText: criteriaForModel,
          feedbackGuidance: guidanceInput,
          guidanceScope,
          questionId: question.id,
          outcomes: opts.outcomes,
          priorDrafts: opts.priorDrafts,
          draftVersion: opts.draftVersion,
          answer: answerText,
        }),
        label: 'multi:short',
        draft: answerText,
        hiddenText: compiledGuidance.hiddenText,
        taskSource: taskDescription,
        criteriaSource: criteriaForModel,
        outcomesSource: opts.outcomes.join('\n'),
        expectedOutcomeIds: opts.outcomeIds,
        feedbackGuidance: guidanceInput,
        guidanceScope,
        expectedCriterionIds: stableCriteria?.ids || [],
        criteriaExpected: hasCriteria,
        maxActions: question.marks <= 2 ? 1 : question.marks <= 4 ? 2 : 3,
        maxTokens: shortAnswerMaxTokens(question.marks),
        maxAuthoredWords: (
          question.marks <= 2 ? 260 : question.marks <= 4 ? 420 : 560
        ) + Math.max(0, (stableCriteria?.ids.length || 0) - 2) * 25,
        isRevision: !!(opts.priorDrafts && opts.priorDrafts.length),
        allowFallback: true,
      });
      v = generated.value || {};
      qualityAttempts = generated.qualityAttempts;
      providerMeta = {
        provider: generated.providerResult.provider,
        model: generated.providerResult.model,
        ...(generated.providerResult.fallback_from
          ? { fallback_from: generated.providerResult.fallback_from }
          : {}),
      };
    } catch (err) {
      log(err, 'multi-short');
      return emptyResult(question, depth, false);
    }
    const extracted = extractTeacherTrace(v, {
      guidanceIds: compiledGuidance.guidanceIds,
      outcomeIds: opts.outcomeIds,
      draft: answerText,
    });
    v = extracted.studentValue;
    return {
      ...v,
      question_id: question.id,
      marks: question.marks,
      depth,
      ok: true,
      what_youve_done_well: { summary: v.what_youve_done_well?.summary || [] },
      improvements: { summary: v.improvements?.summary || [], detail: v.improvements?.detail || [] },
      top_priority: v.top_priority || { summary: '' },
      task_verb_check: v.task_verb_check,
      self_check: v.self_check,
      is_band_rubric: isBandRubric,
      generation: {
        feedback_version: 2,
        prompt_version: 'writing-short-gold-v2-2026-07-25',
        quality_attempts: qualityAttempts,
        quality_gate_passed: true,
        provider: providerMeta?.provider || null,
        model: providerMeta?.model || null,
        fallback_from: providerMeta?.fallback_from || null,
      },
      skill_assessment: [],
      _teacher_trace: extracted.trace,
    };
  }

  // ---- Extended-response path: one diagnostic plan + linked inline notes ----
  const taskVerbs = extractTaskVerbs(question.text);

  let generated;
  try {
    generated = await generateGoldWrittenFeedback({
      client,
      system: opts.holisticSystem,
      user: buildUserPrompt({
        taskDescription,
        taskVerb: taskVerbs[0],
        taskVerbs: taskVerbs.length ? taskVerbs : undefined,
        outcomes: opts.outcomes,
        criteria: [],
        criteriaText: criteriaForModel || undefined,
        studentText: answerText,
        feedbackGuidance: guidanceInput,
        guidanceScope,
        taskType: opts.taskType || undefined,
        priorDrafts: opts.priorDrafts && opts.priorDrafts.length ? opts.priorDrafts : undefined,
        draftVersion: opts.draftVersion,
        readiness: opts.readiness,
        untrusted: false,
      }),
      label: 'multi:holistic',
      draft: answerText,
      hiddenText: compiledGuidance.hiddenText,
      criteriaExpected: hasCriteria,
      taskSource: taskDescription,
      criteriaSource: criteriaForModel,
      outcomesSource: opts.outcomes.join('\n'),
      expectedOutcomeIds: opts.outcomeIds,
      feedbackGuidance: guidanceInput,
      guidanceScope,
      expectedCriterionIds: stableCriteria?.ids || [],
      isRevision: !!(opts.priorDrafts && opts.priorDrafts.length),
      allowFallback: true,
    });
  } catch (err) {
    log(err, 'multi-holistic-quality');
    return emptyResult(question, depth, false);
  }

  const extracted = extractTeacherTrace(generated.value as Record<string, any>, {
    guidanceIds: compiledGuidance.guidanceIds,
    outcomeIds: opts.outcomeIds,
    draft: answerText,
  });
  const h = extracted.studentValue as any;
  const inline = await generateInlineSuggestions(client, {
      taskDescription,
      taskVerbs: taskVerbs.length ? taskVerbs : undefined,
      studentText: answerText,
      holisticImprovements: inlinePlanTextsFromFeedback(h),
      strengthEvidenceQuotes: Array.isArray(h.anchored_strengths)
        ? h.anchored_strengths
            .map((item: any) => typeof item?.evidence_quote === 'string' ? item.evidence_quote : '')
            .filter(Boolean)
        : [],
      strengthPlanTexts: inlineStrengthPlanTextsFromFeedback(h),
      courseName: opts.course || undefined,
      discipline: opts.discipline || undefined,
      yearLevel: opts.yearLevel,
    });
  const inlineSuggestions = acceptedInlineAnnotations(inline);
  if (inlineSuggestions === null) {
    log(new Error(inline.error || 'Inline feedback failed'), 'multi-inline');
    return emptyResult(question, depth, false);
  }

  const { skill_assessment, ...holistic } = h;
  return {
    ...holistic,
    question_id: question.id,
    marks: question.marks,
    depth,
    ok: true,
    what_youve_done_well: holistic.what_youve_done_well || { summary: [] },
    improvements: holistic.improvements || { summary: [], detail: [] },
    top_priority: holistic.top_priority || { summary: '' },
    task_verb_check: holistic.task_verb_check,
    what_a_strong_response_includes: holistic.what_a_strong_response_includes,
    self_check: holistic.self_check,
    overall: holistic.overall,
    criteria_feedback: holistic.criteria_feedback || null,
    inline_suggestions: inlineSuggestions,
    is_band_rubric: isBandRubric,
    generation: {
      feedback_version: 2,
      prompt_version: 'writing-gold-v2-2026-07-25',
      quality_attempts: generated.qualityAttempts,
      quality_gate_passed: true,
      provider: generated.providerResult.provider,
      model: generated.providerResult.model,
      fallback_from: generated.providerResult.fallback_from || null,
    },
    skill_assessment: Array.isArray(skill_assessment) ? skill_assessment : [],
    _teacher_trace: extracted.trace,
  };
}

const CONF_RANK: Record<string, number> = { high: 3, medium: 2, low: 1 };
const CONF_LABEL = ['', 'low', 'medium', 'high'];

/**
 * Collapse the per-question skill reads into ONE assessment per dimension, so
 * recordSkillSignals logs exactly one observation per dimension for this
 * submission (and never duplicate-keys the upsert). Level = confidence-weighted
 * average across the questions that assessed the dimension; confidence = the
 * MEAN confidence of those reads; note = the most specific (longest) one.
 *
 * The confidence is the mean, not the max, deliberately: a diluted average level
 * must not inherit the single strongest part's confidence, or the rollup folds a
 * watered-down reading in at full weight (an upward calibration leak). Weighting
 * the level by each part's confidence lets a confident part count for more than a
 * tentative one.
 */
export function aggregateSkillAssessments(groups: any[][]): any[] {
  const LV = LEVEL_VALUE as Record<string, number>;
  const byDim = new Map<string, { levels: number[]; confRanks: number[]; notes: string[] }>();
  for (const group of groups) {
    if (!Array.isArray(group)) continue;
    for (const sig of group) {
      if (!sig || sig.assessed === false) continue;
      const dim = typeof sig.dimension === 'string' ? sig.dimension : '';
      const level = typeof sig.level === 'string' ? sig.level.toLowerCase() : '';
      if (!dim || LV[level] == null) continue;
      const e = byDim.get(dim) || { levels: [], confRanks: [], notes: [] };
      e.levels.push(LV[level]);
      e.confRanks.push(CONF_RANK[typeof sig.confidence === 'string' ? sig.confidence.toLowerCase() : 'medium'] ?? 2);
      const note = typeof sig.note === 'string' ? sig.note.trim() : '';
      if (note) e.notes.push(note);
      byDim.set(dim, e);
    }
  }
  const out: any[] = [];
  for (const [dimension, e] of byDim) {
    const wsum = e.confRanks.reduce((a, b) => a + b, 0);
    // Confidence-weighted level; fall back to a plain mean if every weight is 0.
    const avg = wsum > 0
      ? e.levels.reduce((acc, lv, i) => acc + lv * e.confRanks[i], 0) / wsum
      : e.levels.reduce((a, b) => a + b, 0) / e.levels.length;
    const level = SKILL_LEVELS[Math.max(1, Math.min(5, Math.round(avg))) - 1];
    const meanConf = Math.round(wsum / e.confRanks.length);
    const confidence = CONF_LABEL[Math.max(1, Math.min(3, meanConf))] || 'medium';
    const note = e.notes.sort((a, b) => b.length - a.length)[0] || '';
    out.push({ dimension, assessed: true, level, confidence, note });
  }
  return out;
}
