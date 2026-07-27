/**
 * Gold-standard written-feedback contract and deterministic quality gate.
 *
 * The model is asked for one evidence map, not three independent opinions.
 * Student-facing views (priority card, improvement list, criteria view and
 * inline annotations) can all be derived from these same records.
 *
 * The gate deliberately checks things a language model should not be trusted
 * to self-police: exact evidence anchors, cardinality, duplicate priorities,
 * outcome language, obvious answer-writing and hidden-content overlap.
 */

import type Anthropic from '@anthropic-ai/sdk';
import { callTool, type ToolCallResult } from './anthropic-tool-call.js';
import { HOLISTIC_FEEDBACK_TOOL, SHORT_ANSWER_FEEDBACK_TOOL } from './feedback-tools.js';
import { stableCriterionRequirements } from './feedback-criteria.js';
import {
  compileFeedbackGuidance,
  scopeFeedbackGuidance,
  type FeedbackGuidanceInput,
  type FeedbackGuidanceTarget,
} from './feedback-guidance.js';

export type AlignmentStatus = 'met' | 'partly_met' | 'not_yet' | 'not_assessable';
export type FeedbackAnchorKind = 'quote' | 'missing_requirement' | 'whole_response';

export interface GoldStrength {
  evidence_quote: string;
  why_it_works: string;
  keep_doing: string;
}

export interface GoldAlignment {
  criterion_id: string;
  requirement: string;
  status: AlignmentStatus;
  evidence_quote?: string;
  feedback: string;
}

export interface GoldRevisionAction {
  id: string;
  priority: number;
  summary: string;
  anchor: {
    kind: FeedbackAnchorKind;
    text: string;
    occurrence?: number;
  };
  diagnosis: string;
  why_it_matters: string;
  steps: string[];
  self_check: string;
  criterion_reference?: string;
}

export interface GoldWrittenFeedback {
  feedback_version: 2;
  revision_progress: {
    is_revision: boolean;
    resolved: string[];
    still_working: string[];
  };
  anchored_strengths: GoldStrength[];
  task_alignment: {
    status: AlignmentStatus;
    summary: string;
    evidence_quote?: string;
  };
  revision_actions: GoldRevisionAction[];
  criteria_alignment: GoldAlignment[];
  overall: {
    summary: string;
    detail: string;
  };
  submission_check: string;
  skill_assessment?: unknown[];
  /** Teacher-only provenance; never rendered as student feedback. */
  teacher_trace?: {
    guidance?: Array<{
      guidance_id?: string;
      status?: 'applied' | 'not_observed' | 'ignored_conflict' | 'out_of_scope';
      action_id?: string;
      reason?: string;
    }>;
    outcomes?: unknown[];
  };
}

export interface FeedbackQualityContext {
  draft: string;
  /** Hidden teacher-only text. It should normally be omitted from the model. */
  hiddenText?: string | null;
  criteriaExpected?: boolean;
  /** Visible task and criteria sources used to reject invented requirements. */
  taskSource?: string | null;
  criteriaSource?: string | null;
  /** Bounded curriculum context only; deliberately never a requirement source. */
  outcomesSource?: string | null;
  /** Prompt-local O# ids whose supplied descriptors can support an audit trace. */
  expectedOutcomeIds?: string[];
  /** Structured teacher guidance; deliberately never a requirement source. */
  feedbackGuidance?: FeedbackGuidanceInput;
  guidanceScope?: FeedbackGuidanceTarget;
  expectedCriterionIds?: string[];
  maxActions?: number;
  /** Maximum model-authored words shown to the student, excluding copied evidence/task text. */
  maxAuthoredWords?: number;
  /** Internal: short payloads synthesise overall fields only for shared validation. */
  shortForm?: boolean;
  isRevision?: boolean;
}

export interface FeedbackQualityResult {
  ok: boolean;
  errors: string[];
}

/**
 * Replace model-authored criterion labels with the exact teacher-authored
 * wording associated with each validated C#/D# ID. This makes criterion
 * identity deterministic and prevents both accidental renaming and invented
 * requirements from reaching the student.
 */
export function withCanonicalCriterionRequirements<T>(
  raw: T,
  criteriaSource?: string | null,
): T {
  const value = asRecord(raw);
  if (!value || !Array.isArray(value.criteria_alignment)) return raw;
  const requirements = stableCriterionRequirements(criteriaSource);
  if (!Object.keys(requirements).length) return raw;
  return {
    ...value,
    criteria_alignment: value.criteria_alignment.map((criterion: unknown) => {
      const item = asRecord(criterion);
      if (!item) return criterion;
      const id = clean(item.criterion_id).toUpperCase();
      return requirements[id]
        ? { ...item, requirement: requirements[id] }
        : item;
    }),
  } as T;
}

const OUTCOME_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'a performance band', re: /\b(?:band\s*[1-6]|top[- ]?band|upper[- ]?band|high[- ]?band|lower[- ]?band|low[- ]?band)\b/i },
  { label: 'a grade', re: /\b(?:grade\s*[a-e]|[a-e][+-]?\s*grade)\b/i },
  { label: 'a predicted score', re: /\b\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?\b/i },
  { label: 'a mark gain/loss', re: /\b(?:gain|get|earn|lose|pick up|cost you|worth)\b.{0,35}\bmarks?\b/i },
  { label: 'a mark range', re: /\b(?:mark range|marks? out of|marks?\s+available)\b/i },
  { label: 'a mark descriptor', re: /\b(?:\d+\s*[–—-]\s*\d+|(?:one|two|three|four|five|six|seven|eight|nine|ten)[-\s])\s*marks?\b/i },
  { label: 'a performance level', re: /\b(?:(?:highest|lowest|top|upper|lower|current)\s+performance\s+level|working\s+at\s+(?:the\s+)?(?:highest|lowest|top|upper|lower)\s+level)\b/i },
];

const ANSWER_WRITING_PATTERNS: Array<{ label: string; re: RegExp }> = [
  { label: 'a replacement sentence', re: /\b(?:write|add|use|include|open with)\s+(?:a|the|this|your)?\s*sentence\s+(?:like|such as|that says)\b/i },
  { label: 'model wording', re: /\b(?:you could|you should|try to)\s+(?:write|say|phrase it as)\b/i },
  { label: 'model wording', re: /\btry\s+(?:framing|phrasing)\s+(?:this|that|it|your\s+(?:claim|answer|conclusion|argument))\s+as\b/i },
  { label: 'a direct replacement', re: /\breplace\b.{0,80}\bwith\b/i },
  { label: 'a completed answer stem', re: /\b(?:your answer should say|the answer is|the correct answer is)\b/i },
  { label: 'task-specific claim wording', re: /\b(?:state|claim|argue|conclude|write|say)\s+that\b/i },
  { label: 'a supplied claim or sentence', re: /\b(?:use|include|add)\s+(?:the\s+)?(?:claim|argument|point|sentence|wording)\s+(?:that|["“])/i },
  { label: 'a corrected replacement', re: /\b(?:change|correct|rewrite|revise)\s+(?:line|sentence|paragraph|answer)\b[^.!?\n]{0,80}\b(?:to|as|with)\b/i },
  { label: 'proposed answer wording', re: /\b(?:your|the)\s+(?:revised|new|improved|stronger|better)?\s*(?:claim|sentence|argument|answer|wording)\s+(?:can|could|should|would)\s+be\s*:/i },
  { label: 'a supplied claim', re: /\b(?:a|the)\s+(?:stronger|better|revised|improved)\s+(?:claim|argument|conclusion|thesis|answer)\s+(?:is|would\s+be)\b/i },
  { label: 'task-specific evidence', re: /\bthe\s+missing\s+(?:example|evidence|quotation|quote|statistic|source|case study|conclusion|claim)\s+is\b/i },
  { label: 'task-specific evidence', re: /(?:^|\n|[.!?]\s+)for\s+example,\s+/i },
  {
    label: 'a supplied conclusion',
    re: /\bfor\s+(?:your|the)\s+(?:conclusion|thesis|claim|topic sentence|answer),?\s+(?!(?:check|ask|decide|review|compare|verify|make\s+sure)\b)/i,
  },
];

const GENERIC_FEEDBACK_PATTERNS: RegExp[] = [
  /^(?:(?:you|this|that|it|the\s+(?:response|answer)|your\s+(?:response|answer))\s+)?(?:partly|mostly|generally|somewhat)?\s*(?:answers?|addresses|responds?\s+to)\s+(?:the\s+)?(?:question|task)[.!]?$/i,
  /^(?:this|that|it)\s+(?:could|can|would|should)\s+be\s+(?:stronger|better|clearer|more\s+developed|improved)[.!]?$/i,
  /^(?:this|that|it)\s+(?:would|will|could)\s+improve\s+(?:your|the)\s+(?:answer|response|work|writing)[.!]?$/i,
  /^(?:this\s+is\s+)?(?:a\s+)?(?:reasonable|good|solid|promising)\s+start[.!]?$/i,
  /^(?:(?:there\s+is|(?:this|that|it|the\s+(?:response|answer)|your\s+(?:response|answer))\s+has)\s+)?room\s+to\s+improve[.!]?$/i,
  /^(?:is|does)\s+(?:it|this|your\s+(?:answer|response|work))\s+(?:better|stronger|clearer|improved)\??$/i,
  /^(?:add|use|include|provide)\s+(?:some\s+|more\s+|further\s+|relevant\s+)?(?:detail|evidence|analysis|examples?|explanation|information|support)[.!]?$/i,
  /^(?:develop|improve|strengthen|expand|deepen|elaborate(?:\s+on)?|clarify)\s+(?:your\s+|the\s+|this\s+)?(?:analysis|explanation|argument|response|answer|paragraph|section|point|idea|detail|evidence|clarity)(?:\s+(?:further|more))?(?:\s+(?:here|at\s+this\s+point|in\s+this\s+section|in\s+the\s+\w+\s+paragraph))?[.!]?$/i,
  /^(?:improve|strengthen|develop|expand|revise)\s+(?:your|the|this)\s+(?:(?:first|second|third|final|\d+(?:st|nd|rd|th)?)\s+)?(?:paragraph|section|answer|response)[.!]?$/i,
  /^(?:be|make\s+(?:this|it|your\s+(?:answer|response|point)))\s+more\s+(?:specific|clear|detailed|analytical)[.!]?$/i,
];

function isGenericFeedbackText(value: unknown): boolean {
  const text = clean(value).replace(/\s+/g, ' ');
  return !!text && GENERIC_FEEDBACK_PATTERNS.some((pattern) => pattern.test(text));
}

/** Reusable guardrail scan for inline/maths/short student-facing prose. */
export function scanStudentFeedbackSafety(text: string): string[] {
  const errors: string[] = [];
  for (const pattern of OUTCOME_PATTERNS) {
    const match = pattern.re.exec(text);
    if (match) errors.push(`mentions ${pattern.label}: “${match[0].slice(0, 180)}”`);
  }
  for (const pattern of ANSWER_WRITING_PATTERNS) {
    const match = pattern.re.exec(text);
    if (match) errors.push(`appears to provide ${pattern.label}: “${match[0].slice(0, 180)}”`);
  }
  return errors;
}

function asRecord(value: unknown): Record<string, any> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, any>
    : null;
}

function clean(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function tooLong(value: unknown, max: number): boolean {
  return clean(value).length > max;
}

function normaliseCopiedRequirement(value: unknown): string {
  return clean(value).toLowerCase().replace(/\s+/g, ' ');
}

/**
 * Student-facing prose actually authored by the model. Exact evidence, copied
 * task requirements and canonical criterion wording are deliberately excluded:
 * they must not create false answer-writing/leak failures or consume the
 * feedback's cognitive-load budget.
 */
function modelAuthoredStudentText(
  value: GoldWrittenFeedback,
  visibleRequirementSource: string,
  includeOverall: boolean,
): string {
  const bits: string[] = [];
  const normalisedRequirementSource = normaliseCopiedRequirement(visibleRequirementSource);
  const add = (item: unknown) => {
    const text = clean(item);
    if (text) bits.push(text);
  };

  for (const strength of value.anchored_strengths || []) {
    // Evidence quotes are the student's own words, so exclude them from
    // outcome/answer-writing scans.
    add(strength.why_it_works);
    add(strength.keep_doing);
  }
  for (const item of value.revision_progress?.resolved || []) add(item);
  for (const item of value.revision_progress?.still_working || []) add(item);
  add(value.task_alignment?.summary);
  for (const action of value.revision_actions || []) {
    if (action.anchor?.kind === 'whole_response') add(action.anchor?.text);
    if (
      action.anchor?.kind === 'missing_requirement'
      && !normalisedRequirementSource.includes(normaliseCopiedRequirement(action.anchor?.text))
    ) {
      // A paraphrased anchor was authored by the model. It remains allowed
      // when semantically grounded, but must still pass safety/leak/word gates.
      add(action.anchor?.text);
    }
    add(action.summary);
    add(action.diagnosis);
    add(action.why_it_matters);
    (action.steps || []).forEach(add);
    add(action.self_check);
    add(action.criterion_reference);
  }
  for (const criterion of value.criteria_alignment || []) {
    add(criterion.feedback);
  }
  if (includeOverall) {
    add(value.overall?.summary);
    add(value.overall?.detail);
  }
  add(value.submission_check);
  return bits.join('\n');
}

function normalWords(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

const HIDDEN_OVERLAP_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'because', 'been', 'before',
  'by', 'for', 'from', 'has', 'have', 'in', 'into', 'is', 'it', 'its', 'of',
  'on', 'or', 'that', 'the', 'their', 'then', 'this', 'to', 'was', 'were',
  'when', 'with', 'your',
]);
const COMMON_FEEDBACK_WORDS = new Set([
  'accurate', 'analyse', 'analysis', 'answer', 'argument', 'claim', 'claims',
  'clear', 'clearer', 'compare', 'comparison', 'conclusion', 'criteria',
  'criterion', 'describe', 'description', 'detail', 'details', 'evidence',
  'example', 'examples', 'explain', 'explains', 'factor', 'factors', 'idea',
  'ideas', 'improve', 'introduction', 'judgement', 'link', 'needs', 'opening',
  'overall', 'paragraph', 'point', 'reasoning', 'relevant', 'response',
  'section', 'sentence', 'sequence', 'specific', 'strong', 'structure',
  'support', 'supported', 'supports', 'task', 'use', 'used', 'uses',
]);
const SENSITIVE_HIDDEN_CUES =
  /\b(?:ai|chatgpt|llm|plagiar(?:ism|ised|ized)|parent|guardian|iep|disability|wellbeing|welfare|safeguarding|suspect(?:ed)?|contact(?:ed)?|incident|misconduct|cheat(?:ing)?|confidential|private)\b/i;

function hiddenOverlap(
  output: string,
  hidden: string,
  visibleText?: string | null,
): string | null {
  const hiddenWords = normalWords(hidden);
  const outputNormal = ` ${normalWords(output).join(' ')} `;
  const visibleNormal = ` ${normalWords(visibleText || '').join(' ')} `;
  if (hiddenWords.length < 2) return null;
  if (hiddenWords.length < 4) {
    const phrase = hiddenWords.join(' ');
    return hiddenWords.length >= 2
      && phrase.length >= 12
      && outputNormal.includes(` ${phrase} `)
      && !visibleNormal.includes(` ${phrase} `)
      ? phrase
      : null;
  }

  // Search longest-first so errors identify the most specific overlap. Four
  // words is enough to catch a decisive hidden method/criterion fragment, but
  // only when the window has at least two meaningful terms and is not already
  // present in the student's visible draft/task/criteria.
  for (let size = Math.min(8, hiddenWords.length); size >= 2; size--) {
    for (let index = 0; index <= hiddenWords.length - size; index++) {
      const words = hiddenWords.slice(index, index + size);
      const phrase = words.join(' ');
      const contentWords = words.filter(
        (word) => word.length >= 3 && !HIDDEN_OVERLAP_STOPWORDS.has(word),
      );
      const uncommonWords = contentWords.filter(
        (word) => !COMMON_FEEDBACK_WORDS.has(word),
      );
      const distinctiveEnough = size >= 7
        ? contentWords.length >= 3 && phrase.length >= 24
        : size >= 4
          ? contentWords.length >= 2
            && phrase.length >= 16
            && (
              uncommonWords.length >= 2
              || SENSITIVE_HIDDEN_CUES.test(phrase)
            )
        : size === 3
          ? contentWords.length >= 2
            && phrase.length >= 10
            && SENSITIVE_HIDDEN_CUES.test(phrase)
          : contentWords.length >= 1
            && phrase.length >= 8
            && SENSITIVE_HIDDEN_CUES.test(phrase);
      if (
        distinctiveEnough
        && outputNormal.includes(` ${phrase} `)
        && !visibleNormal.includes(` ${phrase} `)
      ) {
        return phrase;
      }
    }
  }
  return null;
}

function tokenSet(value: string): Set<string> {
  return new Set(normalWords(value).filter((word) => word.length > 3));
}

function jaccard(a: string, b: string): number {
  const left = tokenSet(a);
  const right = tokenSet(b);
  if (!left.size || !right.size) return 0;
  let intersection = 0;
  for (const token of left) if (right.has(token)) intersection++;
  return intersection / (left.size + right.size - intersection);
}

const GROUNDING_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'for', 'from', 'how',
  'in', 'into', 'is', 'it', 'of', 'on', 'or', 'that', 'the', 'their', 'this',
  'to', 'use', 'using', 'what', 'when', 'where', 'which', 'why', 'with', 'your',
]);

function contentWords(value: string): string[] {
  return normalWords(value).filter((word) => word.length > 2 && !GROUNDING_STOPWORDS.has(word));
}

function sourceGroundsRequirement(requirement: string, source: string): boolean {
  const req = contentWords(requirement);
  if (!req.length) return false;
  const sourceSet = new Set(contentWords(source));
  const matched = req.filter((word) => sourceSet.has(word)).length;
  return matched >= Math.min(2, req.length) && matched / req.length >= 0.6;
}

const SPECIFIC_REQUIREMENT_CUE =
  /\b(?:(?:task|question|criterion|criteria|rubric)\b[^.!?\n]{0,35}\b(?:requires?|asks?\s+(?:you\s+)?(?:for|to\s+(?:include|use|provide|write))|expects?)|required|requirement|must\s+(?:include|use|provide|contain)|needs?\s+to\s+(?:include|use|provide|contain))\b/i;
const SPECIFIC_REQUIREMENT_DETAIL =
  /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|peer[- ]reviewed|australian|current|recent|statistics?|quotations?|quotes?|sources?|references?|case\s+stud(?:y|ies)|examples?|paragraphs?|words?|headings?|introduction|conclusion|recommendations?|bibliograph(?:y|ies))\b/i;
const SPECIFIC_CONTENT_DIRECTIVE =
  /\b(?:add|include|use|provide|supply|cite|draw\s+on)\b[^.!?\n]{0,70}\b(?:peer[- ]reviewed|australian|current|recent|statistics?|quotations?|quotes?|sources?|references?|case\s+stud(?:y|ies)|examples?|paragraphs?|words?|headings?|introduction|conclusion|recommendations?|bibliograph(?:y|ies))\b/i;
const SPECIFIC_REQUIREMENT_DETAIL_GLOBAL =
  /\b(?:\d+|one|two|three|four|five|six|seven|eight|nine|ten|peer[- ]reviewed|australian|current|recent|statistics?|quotations?|quotes?|sources?|references?|case\s+stud(?:y|ies)|examples?|paragraphs?|words?|headings?|introduction|conclusion|recommendations?|bibliograph(?:y|ies))\b/gi;

function sourceGroundsSpecificDetails(clause: string, source: string): boolean {
  if (!source) return false;
  const details = Array.from(clause.matchAll(SPECIFIC_REQUIREMENT_DETAIL_GLOBAL))
    .map((match) => normalWords(match[0]).join(' '))
    .filter(Boolean);
  if (!details.length) return sourceGroundsRequirement(clause, source);
  const normalSource = ` ${normalWords(source).join(' ')} `;
  return details.every((detail) =>
    normalSource.includes(` ${detail} `)
    // "Both texts/extracts" is the ordinary task wording for two. Do not treat
    // a diagnostic such as "two separate mini-essays" as an invented count.
    || (detail === 'two' && normalSource.includes(' both ')),
  );
}

/**
 * Catch high-confidence invented requirements wherever they are smuggled into
 * an otherwise valid action. General revision processes remain allowed; this
 * targets claims that the task requires a particular number, evidence type or
 * format and checks that claim against the visible brief/rubric.
 */
function unsupportedSpecificRequirement(text: string, source: string): string | null {
  const clauses = text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((item) => item.trim())
    .filter(Boolean);
  for (const clause of clauses) {
    if (
      (
        (SPECIFIC_REQUIREMENT_CUE.test(clause) && SPECIFIC_REQUIREMENT_DETAIL.test(clause))
        || SPECIFIC_CONTENT_DIRECTIVE.test(clause)
      )
      && !sourceGroundsSpecificDetails(clause, source)
    ) {
      return clause;
    }
  }
  return null;
}

function countExactOccurrences(text: string, quote: string): number {
  if (!quote) return 0;
  let count = 0;
  let from = 0;
  while (from <= text.length - quote.length) {
    const index = text.indexOf(quote, from);
    if (index < 0) break;
    count++;
    from = index + Math.max(1, quote.length);
  }
  return count;
}

function validAlignmentStatus(value: unknown): value is AlignmentStatus {
  return value === 'met' || value === 'partly_met' || value === 'not_yet' || value === 'not_assessable';
}

/**
 * The complete authority for student requirements. Outcomes and teacher
 * guidance are intentionally absent: they can add context or focus, but cannot
 * turn an unstated expectation into a missing requirement.
 */
export function visibleFeedbackRequirementSource(
  context: Pick<FeedbackQualityContext, 'taskSource' | 'criteriaSource'>,
): string {
  return [context.taskSource, context.criteriaSource]
    .filter(Boolean)
    .join('\n');
}

function skillAssessmentAuthoredText(value: GoldWrittenFeedback): string {
  if (!Array.isArray(value.skill_assessment)) return '';
  return value.skill_assessment
    .map((raw) => {
      const item = asRecord(raw);
      return item ? clean(item.note) : '';
    })
    .filter(Boolean)
    .join('\n');
}

/** Deep semantic/grounding validation performed before feedback is persisted. */
export function validateGoldWrittenFeedback(
  raw: unknown,
  context: FeedbackQualityContext,
): FeedbackQualityResult {
  const errors: string[] = [];
  const value = asRecord(raw) as GoldWrittenFeedback | null;
  if (!value) return { ok: false, errors: ['Output is not an object.'] };
  const visibleRequirementSource = visibleFeedbackRequirementSource(context);
  const scopedGuidance = scopeFeedbackGuidance(
    context.feedbackGuidance,
    context.guidanceScope,
  );
  const compiledGuidance = compileFeedbackGuidance(
    context.feedbackGuidance,
    {
      target: context.guidanceScope,
      sources: {
        taskSource: context.taskSource,
        criteriaSource: context.criteriaSource,
        draft: context.draft,
      },
    },
  );
  const allGuidanceText = [
    ...scopedGuidance.guidance.safe_to_mention.map((item) => item.text),
    ...scopedGuidance.guidance.private_anchors.map((item) => item.text),
  ].join('\n');
  const privateGuidanceText = scopedGuidance.guidance.private_anchors
    .map((item) => item.text)
    .join('\n');
  const checkStudentTextQuality = (
    label: string,
    text: unknown,
    options: { generic?: boolean; requirement?: boolean } = {},
  ) => {
    const cleaned = clean(text);
    if (!cleaned) return;
    if (options.generic !== false && isGenericFeedbackText(cleaned)) {
      errors.push(`${label} is generic; name the exact evidence, gap or checking operation.`);
    }
    if (options.requirement !== false) {
      const unsupported = unsupportedSpecificRequirement(cleaned, visibleRequirementSource);
      if (unsupported) {
        errors.push(
          `${label} invents a specific task requirement that is not in the visible brief or criteria: ` +
          `“${unsupported.slice(0, 220)}”`,
        );
      }
    }
  };

  if (value.feedback_version !== 2) errors.push('feedback_version must be 2.');

  const progress = asRecord(value.revision_progress);
  if (!progress) {
    errors.push('revision_progress is required.');
  } else {
    if (typeof progress.is_revision !== 'boolean') errors.push('revision_progress.is_revision must be boolean.');
    if (context.isRevision === true && progress.is_revision !== true) {
      errors.push('revision_progress must recognise that this is a resubmission.');
    }
    if (context.isRevision === false && progress.is_revision !== false) {
      errors.push('revision_progress must be false on a first draft.');
    }
    for (const key of ['resolved', 'still_working'] as const) {
      const list = progress[key];
      if (!Array.isArray(list)) {
        errors.push(`revision_progress.${key} must be an array.`);
      } else if (list.length > 3 || list.some((item) => !clean(item) || tooLong(item, 350))) {
        errors.push(`revision_progress.${key} must contain at most three non-empty items.`);
      } else {
        list.forEach((item, index) => {
          checkStudentTextQuality(`revision_progress.${key}[${index}]`, item);
        });
      }
    }
    if (progress.is_revision === false && (
      (Array.isArray(progress.resolved) && progress.resolved.length)
      || (Array.isArray(progress.still_working) && progress.still_working.length)
    )) {
      errors.push('First-draft revision_progress arrays must be empty.');
    }
    if (progress.is_revision === true) {
      const resolvedCount = Array.isArray(progress.resolved)
        ? progress.resolved.filter((item) => !!clean(item)).length
        : 0;
      const stillWorkingCount = Array.isArray(progress.still_working)
        ? progress.still_working.filter((item) => !!clean(item)).length
        : 0;
      if (resolvedCount + stillWorkingCount === 0) {
        errors.push(
          'Revision feedback must identify at least one resolved or still-working item.',
        );
      }
    }
  }

  const strengths = Array.isArray(value.anchored_strengths) ? value.anchored_strengths : [];
  if (!Array.isArray(value.anchored_strengths)) errors.push('anchored_strengths must be an array.');
  if (strengths.length > 2) errors.push('Use no more than two genuine strengths.');
  strengths.forEach((strength, index) => {
    const item = asRecord(strength);
    if (!item) {
      errors.push(`Strength ${index + 1} is not an object.`);
      return;
    }
    const quote = clean(item.evidence_quote);
    if (!quote || !context.draft.includes(quote)) {
      errors.push(`Strength ${index + 1} needs an exact quote copied from the draft.`);
    }
    if (tooLong(quote, 400)) errors.push(`Strength ${index + 1} quote is too long.`);
    if (!clean(item.why_it_works)) errors.push(`Strength ${index + 1} needs why_it_works.`);
    if (tooLong(item.why_it_works, 500)) errors.push(`Strength ${index + 1} why_it_works is too long.`);
    checkStudentTextQuality(`Strength ${index + 1} why_it_works`, item.why_it_works);
    if (!clean(item.keep_doing)) errors.push(`Strength ${index + 1} needs keep_doing.`);
    if (tooLong(item.keep_doing, 240)) errors.push(`Strength ${index + 1} keep_doing is too long.`);
    checkStudentTextQuality(`Strength ${index + 1} keep_doing`, item.keep_doing);
  });

  const taskAlignment = asRecord(value.task_alignment);
  if (!taskAlignment) {
    errors.push('task_alignment is required.');
  } else {
    if (!validAlignmentStatus(taskAlignment.status)) errors.push('task_alignment.status is invalid.');
    const alignmentSummary = clean(taskAlignment.summary);
    if (!alignmentSummary) errors.push('task_alignment.summary is required.');
    if (tooLong(taskAlignment.summary, 500)) errors.push('task_alignment.summary is too long.');
    checkStudentTextQuality('task_alignment.summary', taskAlignment.summary);
    const quote = clean(taskAlignment.evidence_quote);
    if (quote && !context.draft.includes(quote)) {
      errors.push('task_alignment.evidence_quote must be copied exactly from the draft.');
    }
    if (tooLong(quote, 400)) errors.push('task_alignment.evidence_quote is too long.');
    if ((taskAlignment.status === 'met' || taskAlignment.status === 'partly_met') && !quote) {
      errors.push('task_alignment needs an exact evidence quote when the response meets or partly meets the task.');
    }
  }

  const actions = Array.isArray(value.revision_actions) ? value.revision_actions : [];
  if (!Array.isArray(value.revision_actions)) errors.push('revision_actions must be an array.');
  const maxActions = Math.max(1, Math.min(3, context.maxActions ?? 3));
  if (actions.length < 1 || actions.length > maxActions) {
    errors.push(`Give between one and ${maxActions} prioritised revision action${maxActions === 1 ? '' : 's'}.`);
  }
  const actionIds = new Set<string>();
  actions.forEach((action, index) => {
    const item = asRecord(action);
    if (!item) {
      errors.push(`Revision action ${index + 1} is not an object.`);
      return;
    }
    const expectedPriority = index + 1;
    if (item.priority !== expectedPriority) {
      errors.push(`Revision action ${index + 1} must have priority ${expectedPriority}.`);
    }
    const id = clean(item.id);
    if (id !== `A${expectedPriority}`) {
      errors.push(`Revision action ${index + 1} id must be A${expectedPriority}.`);
    }
    if (!id || actionIds.has(id)) errors.push(`Revision action ${index + 1} needs a unique id.`);
    if (id) actionIds.add(id);
    if (!clean(item.summary)) errors.push(`Revision action ${index + 1} needs a summary.`);
    if (tooLong(item.summary, 220)) errors.push(`Revision action ${index + 1} summary is too long.`);
    checkStudentTextQuality(`Revision action ${index + 1} summary`, item.summary);
    if (!clean(item.diagnosis)) errors.push(`Revision action ${index + 1} needs a diagnosis.`);
    if (tooLong(item.diagnosis, 700)) errors.push(`Revision action ${index + 1} diagnosis is too long.`);
    checkStudentTextQuality(`Revision action ${index + 1} diagnosis`, item.diagnosis);
    if (!clean(item.why_it_matters)) errors.push(`Revision action ${index + 1} needs why_it_matters.`);
    if (tooLong(item.why_it_matters, 500)) errors.push(`Revision action ${index + 1} why_it_matters is too long.`);
    checkStudentTextQuality(`Revision action ${index + 1} why_it_matters`, item.why_it_matters);
    if (!clean(item.self_check)) errors.push(`Revision action ${index + 1} needs a self_check.`);
    if (tooLong(item.self_check, 350)) errors.push(`Revision action ${index + 1} self_check is too long.`);
    checkStudentTextQuality(`Revision action ${index + 1} self_check`, item.self_check);
    if (tooLong(item.criterion_reference, 300)) errors.push(`Revision action ${index + 1} criterion_reference is too long.`);
    checkStudentTextQuality(
      `Revision action ${index + 1} criterion_reference`,
      item.criterion_reference,
      { generic: false },
    );

    const anchor = asRecord(item.anchor);
    if (!anchor || !['quote', 'missing_requirement', 'whole_response'].includes(anchor.kind)) {
      errors.push(`Revision action ${index + 1} needs a valid anchor.`);
    } else {
      const anchorText = clean(anchor.text);
      if (!anchorText) {
        errors.push(`Revision action ${index + 1} anchor needs text.`);
      } else if (tooLong(anchorText, 500)) {
        errors.push(`Revision action ${index + 1} anchor is too long.`);
      } else if (anchor.kind === 'quote' && !context.draft.includes(anchorText)) {
        errors.push(`Revision action ${index + 1} quote anchor must occur exactly in the draft.`);
      } else if (anchor.kind === 'quote') {
        const occurrences = countExactOccurrences(context.draft, anchorText);
        if (anchor.occurrence !== undefined && (
          !Number.isInteger(anchor.occurrence)
          || anchor.occurrence < 1
          || anchor.occurrence > occurrences
        )) {
          errors.push(`Revision action ${index + 1} quote occurrence is invalid.`);
        } else if (occurrences > 1 && anchor.occurrence === undefined) {
          errors.push(`Revision action ${index + 1} must identify which repeated quote occurrence it means.`);
        }
      } else if (anchor.kind === 'missing_requirement') {
        if (!visibleRequirementSource || !sourceGroundsRequirement(anchorText, visibleRequirementSource)) {
          errors.push(`Revision action ${index + 1} missing requirement is not grounded in the supplied task or visible criteria.`);
        }
      } else if (
        anchor.kind === 'whole_response'
        && /^(?:the\s+)?(?:whole|overall|entire)\s+(?:response|answer|draft|work|writing)$|^throughout$/i.test(anchorText)
      ) {
        errors.push(`Revision action ${index + 1} whole-response anchor must name the global feature to inspect.`);
      }
    }

    const steps = Array.isArray(item.steps) ? item.steps.map(clean).filter(Boolean) : [];
    if (steps.length < 1 || steps.length > 3) {
      errors.push(`Revision action ${index + 1} needs one to three concrete steps.`);
    }
    if (steps.some((step) => step.length > 350)) {
      errors.push(`Revision action ${index + 1} has a step that is too long.`);
    }
    steps.forEach((step, stepIndex) => {
      checkStudentTextQuality(`Revision action ${index + 1} step ${stepIndex + 1}`, step);
    });
  });

  for (let i = 0; i < actions.length; i++) {
    for (let j = i + 1; j < actions.length; j++) {
      const a = `${clean((actions[i] as any)?.summary)} ${clean((actions[i] as any)?.diagnosis)}`;
      const b = `${clean((actions[j] as any)?.summary)} ${clean((actions[j] as any)?.diagnosis)}`;
      if (jaccard(a, b) >= 0.72) {
        errors.push(`Revision actions ${i + 1} and ${j + 1} repeat the same diagnosis.`);
      }
    }
  }

  const criteria = Array.isArray(value.criteria_alignment) ? value.criteria_alignment : [];
  if (!Array.isArray(value.criteria_alignment)) errors.push('criteria_alignment must be an array.');
  if (criteria.length > 12) errors.push('criteria_alignment must contain no more than 12 items.');
  if (context.criteriaExpected === false && criteria.length > 0) {
    errors.push('criteria_alignment must be empty when no criteria were supplied.');
  }
  if (context.criteriaExpected && criteria.length === 0) {
    errors.push('criteria_alignment must cover the supplied criteria.');
  }
  const actualCriterionIds = new Set<string>();
  criteria.forEach((criterion, index) => {
    const item = asRecord(criterion);
    if (!item) {
      errors.push(`Criterion alignment ${index + 1} is not an object.`);
      return;
    }
    const criterionId = clean(item.criterion_id).toUpperCase();
    if (!criterionId || !/^[CD]\d{1,2}$/.test(criterionId)) {
      errors.push(`Criterion alignment ${index + 1} needs a valid criterion_id.`);
    } else if (actualCriterionIds.has(criterionId)) {
      errors.push(`Criterion alignment repeats ${criterionId}.`);
    } else {
      actualCriterionIds.add(criterionId);
    }
    const requirement = clean(item.requirement);
    if (!requirement) {
      errors.push(`Criterion alignment ${index + 1} needs a requirement.`);
    } else if (context.criteriaSource && !sourceGroundsRequirement(requirement, context.criteriaSource)) {
      errors.push(`Criterion alignment ${index + 1} requirement is not grounded in the supplied criteria.`);
    }
    if (tooLong(requirement, 400)) errors.push(`Criterion alignment ${index + 1} requirement is too long.`);
    if (!validAlignmentStatus(item.status)) errors.push(`Criterion alignment ${index + 1} has an invalid status.`);
    if (!clean(item.feedback)) errors.push(`Criterion alignment ${index + 1} needs feedback.`);
    if (tooLong(item.feedback, 600)) errors.push(`Criterion alignment ${index + 1} feedback is too long.`);
    checkStudentTextQuality(`Criterion alignment ${index + 1} feedback`, item.feedback);
    const quote = clean(item.evidence_quote);
    if (quote && !context.draft.includes(quote)) {
      errors.push(`Criterion alignment ${index + 1} evidence_quote must occur exactly in the draft.`);
    }
    if (tooLong(quote, 400)) errors.push(`Criterion alignment ${index + 1} evidence_quote is too long.`);
    if ((item.status === 'met' || item.status === 'partly_met') && !quote) {
      errors.push(`Criterion alignment ${index + 1} needs exact evidence for a met or partly met status.`);
    }
  });
  const expectedCriterionIds = context.expectedCriterionIds || [];
  if (expectedCriterionIds.length) {
    const expected = new Set(expectedCriterionIds.map((id) => id.toUpperCase()));
    for (const id of expected) {
      if (!actualCriterionIds.has(id)) errors.push(`criteria_alignment is missing ${id}.`);
    }
    for (const id of actualCriterionIds) {
      if (!expected.has(id)) errors.push(`criteria_alignment contains unknown criterion id ${id}.`);
    }
  }

  if (!clean(value.overall?.summary) || !clean(value.overall?.detail)) {
    errors.push('overall.summary and overall.detail are required.');
  }
  if (tooLong(value.overall?.summary, 300)) errors.push('overall.summary is too long.');
  if (tooLong(value.overall?.detail, 800)) errors.push('overall.detail is too long.');
  checkStudentTextQuality('overall.summary', value.overall?.summary);
  checkStudentTextQuality('overall.detail', value.overall?.detail);
  if (!clean(value.submission_check)) errors.push('submission_check is required.');
  if (tooLong(value.submission_check, 400)) errors.push('submission_check is too long.');
  checkStudentTextQuality('submission_check', value.submission_check);

  const authoredText = modelAuthoredStudentText(
    value,
    visibleRequirementSource,
    context.shortForm !== true,
  );
  const expectedCriterionCount = context.expectedCriterionIds?.length ?? criteria.length;
  const maxAuthoredWords = context.maxAuthoredWords
    ?? Math.min(950, 650 + Math.max(0, expectedCriterionCount - 4) * 30);
  const authoredWordCount = normalWords(authoredText).length;
  if (authoredWordCount > maxAuthoredWords) {
    errors.push(
      `Student-facing feedback has ${authoredWordCount} model-authored words; ` +
      `keep it to ${maxAuthoredWords} or fewer by removing repetition and lower-priority commentary.`,
    );
  }
  for (const issue of scanStudentFeedbackSafety(authoredText)) {
    errors.push(`Student-facing feedback ${issue}.`);
  }

  const expectedOutcomeIds = new Set(
    (context.expectedOutcomeIds || [])
      .map((id) => clean(id).toUpperCase())
      .filter(Boolean),
  );
  const traceRequired = compiledGuidance.guidanceIds.length > 0 || expectedOutcomeIds.size > 0;
  if (value.teacher_trace === undefined && traceRequired) {
    errors.push('teacher_trace is required when teacher guidance or resolved syllabus outcomes are supplied.');
  }
  if (value.teacher_trace !== undefined) {
    const trace = asRecord(value.teacher_trace);
    if (!trace || !Array.isArray(trace.guidance)) {
      errors.push('teacher_trace.guidance must be an array of teacher-only G# records.');
    } else {
      const allowed = new Set(compiledGuidance.guidanceIds);
      const applied = new Set(compiledGuidance.appliedItemIds);
      const outOfScope = new Set(compiledGuidance.outOfScopeGuidanceIds);
      const ignoredDirectives = new Set(
        compiledGuidance.ignoredAuthorityDirectiveIds,
      );
      const seen = new Set<string>();
      const traceText: string[] = [];
      for (const rawTrace of trace.guidance) {
        const item = asRecord(rawTrace);
        if (!item) {
          errors.push('teacher_trace.guidance contains a malformed record.');
          continue;
        }
        const id = clean(item.guidance_id).toUpperCase();
        const status = clean(item.status);
        if (!/^G[1-9]\d*$/.test(id) || !allowed.has(id)) {
          errors.push(`teacher_trace.guidance contains unknown id ${id || '(blank)'}.`);
        } else if (seen.has(id)) {
          errors.push(`teacher_trace.guidance repeats ${id}.`);
        }
        if (!['applied', 'not_observed', 'ignored_conflict', 'out_of_scope'].includes(status)) {
          errors.push(`teacher_trace.guidance has an invalid status for ${id || '(blank)'}.`);
        } else if (outOfScope.has(id) && status !== 'out_of_scope') {
          errors.push(`teacher_trace.guidance must mark ${id} as out_of_scope.`);
        } else if (!outOfScope.has(id) && status === 'out_of_scope') {
          errors.push(`teacher_trace.guidance incorrectly marks in-scope ${id} as out_of_scope.`);
        } else if (ignoredDirectives.has(id) && status !== 'ignored_conflict') {
          errors.push(`teacher_trace.guidance must mark prohibited directive ${id} as ignored_conflict.`);
        } else if (status === 'applied' && !applied.has(id)) {
          errors.push(`teacher_trace.guidance cannot mark unavailable ${id} as applied.`);
        }
        const actionId = clean(item.action_id).toUpperCase();
        if (actionId && !/^A[1-3]$/.test(actionId)) {
          errors.push(`teacher_trace.guidance has an invalid action_id for ${id || '(blank)'}.`);
        } else if (actionId && !actionIds.has(actionId)) {
          errors.push(`teacher_trace.guidance references missing revision action ${actionId}.`);
        }
        const reason = clean(item.reason);
        if (reason) traceText.push(reason);
        if (id) seen.add(id);
      }
      for (const id of allowed) {
        if (!seen.has(id)) errors.push(`teacher_trace.guidance is missing ${id}.`);
      }
      if (traceText.length && privateGuidanceText) {
        const overlap = hiddenOverlap(
          traceText.join('\n'),
          privateGuidanceText,
          visibleRequirementSource,
        );
        if (overlap) errors.push('teacher_trace must not copy private guidance text.');
      }
    }
    if (!trace || !Array.isArray(trace.outcomes)) {
      errors.push('teacher_trace.outcomes must be an array of teacher-only O# records.');
    } else {
      const seen = new Set<string>();
      for (const rawTrace of trace.outcomes) {
        const item = asRecord(rawTrace);
        if (!item) {
          errors.push('teacher_trace.outcomes contains a malformed record.');
          continue;
        }
        const id = clean(item.outcome_id).toUpperCase();
        const taskRelevance = clean(item.task_relevance);
        const status = clean(item.status);
        if (!/^O[1-9]\d*$/.test(id) || !expectedOutcomeIds.has(id)) {
          errors.push(`teacher_trace.outcomes contains unknown id ${id || '(blank)'}.`);
        } else if (seen.has(id)) {
          errors.push(`teacher_trace.outcomes repeats ${id}.`);
        }
        if (!['direct', 'partial', 'not_operationalised'].includes(taskRelevance)) {
          errors.push(`teacher_trace.outcomes has invalid task_relevance for ${id || '(blank)'}.`);
        }
        if (!['met', 'partly_met', 'not_yet', 'not_assessable'].includes(status)) {
          errors.push(`teacher_trace.outcomes has an invalid status for ${id || '(blank)'}.`);
        }
        if (taskRelevance === 'not_operationalised' && status !== 'not_assessable') {
          errors.push(`teacher_trace.outcomes must mark non-operationalised ${id || '(blank)'} as not_assessable.`);
        }
        const quote = clean(item.evidence_quote);
        if (quote && !context.draft.includes(quote)) {
          errors.push(`teacher_trace.outcomes evidence for ${id || '(blank)'} must be copied exactly from the draft.`);
        }
        if ((status === 'met' || status === 'partly_met') && !quote) {
          errors.push(`teacher_trace.outcomes needs exact evidence for ${id || '(blank)'} when status is ${status}.`);
        }
        if (id) seen.add(id);
      }
      for (const id of expectedOutcomeIds) {
        if (!seen.has(id)) errors.push(`teacher_trace.outcomes is missing ${id}.`);
      }
    }
  }

  const hiddenText = [context.hiddenText, privateGuidanceText]
    .filter(Boolean)
    .join('\n');
  if (hiddenText.trim()) {
    const overlap = hiddenOverlap(
      authoredText,
      hiddenText,
      [
        context.draft,
        context.taskSource,
        context.criteriaSource,
      ].filter(Boolean).join('\n'),
    );
    // Never replay the private phrase into the repair prompt.
    if (overlap) errors.push('Student-facing feedback overlaps teacher-only text.');
  }

  // Skill levels are a separate developmental observation. Guidance may focus
  // the feedback plan, but it is not evidence for a skill note or rating.
  const skillText = skillAssessmentAuthoredText(value);
  if (skillText && allGuidanceText) {
    const overlap = hiddenOverlap(
      skillText,
      allGuidanceText,
      [
        context.draft,
        context.taskSource,
        context.criteriaSource,
      ].filter(Boolean).join('\n'),
    );
    if (overlap) {
      errors.push('skill_assessment must be independent of teacher feedback guidance.');
    }
  }

  return { ok: errors.length === 0, errors };
}

function actionDetail(action: GoldRevisionAction): string {
  const location = action.anchor.kind === 'quote'
    ? `At “${action.anchor.text}”, `
    : action.anchor.kind === 'missing_requirement'
      ? `For the missing requirement “${action.anchor.text}”, `
      : 'Across the response, ';
  const steps = action.steps.map((step, index) => `${index + 1}) ${step}`).join(' ');
  return `${location}${action.diagnosis} ${action.why_it_matters} ${steps} Check: ${action.self_check}`.trim();
}

/**
 * Adds legacy fields for historical renderers while retaining the V2 evidence
 * records. New UI should prefer anchored_strengths/revision_actions.
 */
export function withLegacyFeedbackFields(raw: GoldWrittenFeedback): Record<string, any> {
  const strengths = Array.isArray(raw.anchored_strengths) ? raw.anchored_strengths : [];
  const actions = Array.isArray(raw.revision_actions) ? raw.revision_actions : [];
  const first = actions[0];

  return {
    ...raw,
    what_youve_done_well: {
      summary: strengths.map((item) => item.keep_doing),
      detail: strengths.map((item) => `“${item.evidence_quote}” — ${item.why_it_works}`),
    },
    task_verb_check: {
      summary: raw.task_alignment?.summary || '',
      detail: raw.task_alignment?.summary || '',
    },
    improvements: {
      summary: actions.map((item) => item.summary),
      detail: actions.map(actionDetail),
    },
    top_priority: {
      summary: first?.summary || '',
      detail: first ? actionDetail(first) : '',
    },
    overall: raw.overall || { summary: '', detail: '' },
    what_a_strong_response_includes: { summary: [] },
    self_check: raw.submission_check || first?.self_check || '',
    criteria_feedback: (raw.criteria_alignment || []).map((item) => ({
      criterion: item.requirement,
      criterion_id: item.criterion_id,
      strengths: item.status === 'met'
        ? item.feedback
        : '',
      improvements: item.status === 'met' ? '' : item.feedback,
      status: item.status,
      evidence_quote: item.evidence_quote || null,
    })),
  };
}

export interface GoldShortWrittenFeedback {
  feedback_version: 2;
  revision_progress: {
    is_revision: boolean;
    resolved: string[];
    still_working: string[];
  };
  anchored_strengths: GoldStrength[];
  task_alignment: {
    status: AlignmentStatus;
    summary: string;
    evidence_quote?: string;
  };
  revision_actions: GoldRevisionAction[];
  criteria_alignment: GoldAlignment[];
  submission_check: string;
}

function shortAsFull(raw: GoldShortWrittenFeedback): GoldWrittenFeedback {
  const alignmentSummary = raw.task_alignment?.summary || 'Review the task requirements before revising.';
  return {
    ...raw,
    criteria_alignment: Array.isArray(raw.criteria_alignment) ? raw.criteria_alignment : [],
    overall: {
      summary: alignmentSummary,
      detail: alignmentSummary,
    },
    skill_assessment: [],
  };
}

export function validateGoldShortFeedback(
  raw: unknown,
  context: FeedbackQualityContext,
): FeedbackQualityResult {
  const value = asRecord(raw);
  if (!value) return { ok: false, errors: ['Output is not an object.'] };
  return validateGoldWrittenFeedback(
    shortAsFull(value as unknown as GoldShortWrittenFeedback),
    { ...context, shortForm: true },
  );
}

export function withLegacyShortFeedbackFields(raw: GoldShortWrittenFeedback): Record<string, any> {
  const full = withLegacyFeedbackFields(shortAsFull(raw));
  return {
    ...raw,
    what_youve_done_well: full.what_youve_done_well,
    task_verb_check: full.task_verb_check,
    improvements: full.improvements,
    top_priority: full.top_priority,
    self_check: full.self_check,
    criteria_feedback: full.criteria_feedback,
  };
}

export interface GenerateGoldShortFeedbackOptions {
  client?: Anthropic;
  system: string;
  user: string;
  label: string;
  draft: string;
  hiddenText?: string | null;
  taskSource?: string | null;
  criteriaSource?: string | null;
  outcomesSource?: string | null;
  expectedOutcomeIds?: string[];
  feedbackGuidance?: FeedbackGuidanceInput;
  guidanceScope?: FeedbackGuidanceTarget;
  expectedCriterionIds?: string[];
  criteriaExpected?: boolean;
  maxActions: number;
  maxTokens: number;
  maxAuthoredWords?: number;
  isRevision?: boolean;
  allowFallback?: boolean;
}

export interface GeneratedGoldShortFeedback {
  value: Record<string, any>;
  raw: GoldShortWrittenFeedback;
  quality: FeedbackQualityResult;
  providerResult: ToolCallResult<GoldShortWrittenFeedback>;
  qualityAttempts: number;
}

export async function generateGoldShortFeedback(
  opts: GenerateGoldShortFeedbackOptions,
): Promise<GeneratedGoldShortFeedback> {
  const context: FeedbackQualityContext = {
    draft: opts.draft,
    hiddenText: opts.hiddenText,
    criteriaExpected: opts.criteriaExpected,
    maxActions: opts.maxActions,
    maxAuthoredWords: opts.maxAuthoredWords,
    isRevision: opts.isRevision,
    taskSource: opts.taskSource,
    criteriaSource: opts.criteriaSource,
    outcomesSource: opts.outcomesSource,
    expectedOutcomeIds: opts.expectedOutcomeIds,
    feedbackGuidance: opts.feedbackGuidance,
    guidanceScope: opts.guidanceScope,
    expectedCriterionIds: opts.expectedCriterionIds,
  };
  let user = opts.user;
  let lastQuality: FeedbackQualityResult = { ok: false, errors: ['No output generated.'] };
  let lastResult: ToolCallResult<GoldShortWrittenFeedback> | null = null;

  for (let qualityAttempt = 1; qualityAttempt <= 2; qualityAttempt++) {
    const result = await callTool<GoldShortWrittenFeedback>({
      client: opts.client,
      model: 'claude-sonnet-5',
      max_tokens: opts.maxTokens,
      system: opts.system,
      user,
      tool: SHORT_ANSWER_FEEDBACK_TOOL,
      label: qualityAttempt === 1 ? opts.label : `${opts.label}:quality-repair`,
      allowFallback: opts.allowFallback,
      requiredKeys: [
        'feedback_version',
        'task_alignment',
        'revision_actions',
        'submission_check',
      ],
    });
    result.value = withCanonicalCriterionRequirements(result.value, opts.criteriaSource);
    lastResult = result;
    lastQuality = validateGoldShortFeedback(result.value, context);
    if (lastQuality.ok) {
      return {
        value: withLegacyShortFeedbackFields(result.value),
        raw: result.value,
        quality: lastQuality,
        providerResult: result,
        qualityAttempts: qualityAttempt,
      };
    }
    if (qualityAttempt === 1) {
      const issues = lastQuality.errors.slice(0, 10).map((error) => `- ${error}`).join('\n');
      user = `${opts.user}

---

QUALITY-GATE REGENERATION:
Your previous attempt was rejected before the student could see it:
${issues}

Regenerate the complete short-answer feedback object. Fix every issue. Do not
mention this check to the student.`;
    }
  }

  throw new Error(
    `Short-answer feedback failed the quality gate after 2 attempts: ${lastQuality.errors.join(' | ')}` +
    (lastResult ? ` (provider attempts=${lastResult.attempts})` : ''),
  );
}

export interface GenerateGoldWrittenFeedbackOptions {
  client?: Anthropic;
  model?: string;
  maxTokens?: number;
  system: string;
  user: string;
  label: string;
  draft: string;
  hiddenText?: string | null;
  criteriaExpected?: boolean;
  taskSource?: string | null;
  criteriaSource?: string | null;
  outcomesSource?: string | null;
  expectedOutcomeIds?: string[];
  feedbackGuidance?: FeedbackGuidanceInput;
  guidanceScope?: FeedbackGuidanceTarget;
  expectedCriterionIds?: string[];
  maxAuthoredWords?: number;
  isRevision?: boolean;
  allowFallback?: boolean;
}

export interface GeneratedGoldWrittenFeedback {
  value: Record<string, any>;
  raw: GoldWrittenFeedback;
  quality: FeedbackQualityResult;
  providerResult: ToolCallResult<GoldWrittenFeedback>;
  qualityAttempts: number;
}

/**
 * Generates, validates and (once) regenerates written feedback. An invalid
 * second result is rejected rather than consuming one of the student's drafts.
 */
export async function generateGoldWrittenFeedback(
  opts: GenerateGoldWrittenFeedbackOptions,
): Promise<GeneratedGoldWrittenFeedback> {
  const context: FeedbackQualityContext = {
    draft: opts.draft,
    hiddenText: opts.hiddenText,
    criteriaExpected: opts.criteriaExpected,
    isRevision: opts.isRevision,
    taskSource: opts.taskSource,
    criteriaSource: opts.criteriaSource,
    outcomesSource: opts.outcomesSource,
    expectedOutcomeIds: opts.expectedOutcomeIds,
    feedbackGuidance: opts.feedbackGuidance,
    guidanceScope: opts.guidanceScope,
    expectedCriterionIds: opts.expectedCriterionIds,
    maxAuthoredWords: opts.maxAuthoredWords,
  };

  let user = opts.user;
  let lastQuality: FeedbackQualityResult = { ok: false, errors: ['No output generated.'] };
  let lastResult: ToolCallResult<GoldWrittenFeedback> | null = null;

  for (let qualityAttempt = 1; qualityAttempt <= 2; qualityAttempt++) {
    const result = await callTool<GoldWrittenFeedback>({
      client: opts.client,
      model: opts.model || 'claude-sonnet-5',
      max_tokens: opts.maxTokens || 5000,
      system: opts.system,
      user,
      tool: HOLISTIC_FEEDBACK_TOOL,
      cacheSystem: true,
      label: qualityAttempt === 1 ? opts.label : `${opts.label}:quality-repair`,
      allowFallback: opts.allowFallback,
      requiredKeys: [
        'feedback_version',
        'task_alignment',
        'revision_actions',
        'overall',
        'submission_check',
      ],
    });
    result.value = withCanonicalCriterionRequirements(result.value, opts.criteriaSource);
    lastResult = result;
    lastQuality = validateGoldWrittenFeedback(result.value, context);
    if (lastQuality.ok) {
      return {
        value: withLegacyFeedbackFields(result.value),
        raw: result.value,
        quality: lastQuality,
        providerResult: result,
        qualityAttempts: qualityAttempt,
      };
    }

    if (qualityAttempt === 1) {
      const issues = lastQuality.errors.slice(0, 12).map((error) => `- ${error}`).join('\n');
      user = `${opts.user}

---

QUALITY-GATE REGENERATION:
Your previous attempt was rejected before the student could see it:
${issues}

Regenerate the complete feedback object from the original task and draft. Fix
every issue above. Do not mention this quality check to the student.`;
    }
  }

  throw new Error(
    `Written feedback failed the quality gate after 2 attempts: ${lastQuality.errors.join(' | ')}` +
    (lastResult ? ` (provider attempts=${lastResult.attempts})` : ''),
  );
}
