/**
 * Generate inline annotations (Pass 3) for a student draft.
 *
 * Given a draft and the improvements from Pass 1, asks Claude to produce
 * exact-quote-anchored margin notes. Validates every quote appears verbatim
 * in the draft; drops any that don't. Resolves overlapping annotations
 * (keeps the longer, more specific quote).
 *
 * Returns a result object with `ok: false` on API/network failure (so callers
 * who care — e.g. the backfill script — can distinguish "Claude call failed"
 * from "Claude responded but produced no usable annotations"). Never throws.
 */

import Anthropic from '@anthropic-ai/sdk';
import { buildInlineSuggestionsSystemPrompt } from '../prompts/inline-suggestions-system.js';
import { buildInlineSuggestionsUserPrompt } from '../prompts/inline-suggestions-user.js';
import { callTool } from './anthropic-tool-call.js';
import { INLINE_SUGGESTIONS_TOOL } from './feedback-tools.js';
import { scanStudentFeedbackSafety } from './feedback-quality.js';

export type InlineCategory =
  | 'strength'
  | 'clarity'
  | 'evidence'
  | 'depth'
  | 'structure'
  | 'task_alignment'
  | 'mechanics';

const VALID_CATEGORIES: ReadonlySet<string> = new Set<InlineCategory>([
  'strength', 'clarity', 'evidence', 'depth', 'structure', 'task_alignment', 'mechanics',
]);

export interface InlineSuggestion {
  quote: string;
  occurrence: number;
  category: InlineCategory;
  comment: string;
  linked_improvement_index: number | null;
  // Resolved server-side so the client doesn't have to re-search the draft:
  start: number;
  end: number;
}

interface GenerateInput {
  taskDescription: string;
  untrustedTask?: boolean;
  taskVerbs?: string[];
  studentText: string;
  /** Full text of each already-validated A1–A3 action, in index order. */
  holisticImprovements: string[];
  /** Exact evidence quotes already accepted by the V2 written quality gate. */
  strengthEvidenceQuotes?: string[];
  /** Accepted why-it-works/keep-doing text aligned to strengthEvidenceQuotes. */
  strengthPlanTexts?: string[];
  courseName?: string;
  discipline?: string;
  yearLevel?: number | null;
}

export interface GenerateInlineSuggestionsResult {
  /** true if Claude responded successfully (even if zero usable annotations); false if the call itself failed (auth, network, etc.). */
  ok: boolean;
  annotations: InlineSuggestion[];
  /** Populated when ok === false. */
  error?: string;
}

const MAX_ANNOTATIONS = 6;
const MAX_PROVIDER_ATTEMPTS = 2;
const INLINE_RESOLVED_ISSUE_LANGUAGE =
  /\b(?:(?:already|fully)\s+(?:complete|completed|explained|resolved|sufficient)|no\s+(?:change|revision|fix)\s+(?:is\s+)?needed|(?:leave|keep)\s+(?:this|it)\s+as\s+is)\b/i;
const INLINE_PLAN_STOPWORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'because', 'before', 'by', 'can',
  'do', 'for', 'from', 'has', 'have', 'here', 'how', 'if', 'in', 'into', 'is',
  'it', 'its', 'keep', 'make', 'more', 'not', 'of', 'on', 'or', 'that', 'the', 'their',
  'then', 'this', 'to', 'use', 'what', 'when', 'where', 'which', 'why', 'will',
  'with', 'you', 'your',
]);

const INLINE_CATEGORY_TERMS: Record<Exclude<InlineCategory, 'strength'>, Set<string>> = {
  clarity: new Set(['ambiguous', 'clear', 'define', 'explicit', 'focus', 'meaning', 'precise', 'referent', 'specific', 'unclear', 'vague', 'wording']),
  evidence: new Set(['cite', 'claim', 'data', 'evidence', 'example', 'material', 'proof', 'quote', 'reference', 'source', 'statistic', 'support']),
  depth: new Set(['affect', 'analyse', 'cause', 'compare', 'consequence', 'describe', 'effect', 'evaluate', 'explain', 'interpret', 'justify', 'link', 'mechanism', 'reason', 'relationship']),
  structure: new Set(['conclusion', 'introduction', 'order', 'organise', 'paragraph', 'sequence', 'structure', 'thesis', 'topic', 'transition']),
  task_alignment: new Set(['address', 'criterion', 'directive', 'instruction', 'question', 'requirement', 'task', 'verb']),
  mechanics: new Set(['agreement', 'apostrophe', 'capital', 'comma', 'grammar', 'punctuation', 'rhythm', 'spelling', 'syntax', 'tense']),
};

const INLINE_FEATURE_GROUPS: Record<string, Set<string>> = {
  clarity: INLINE_CATEGORY_TERMS.clarity,
  evidence: INLINE_CATEGORY_TERMS.evidence,
  causal_reasoning: new Set(['affect', 'cause', 'consequence', 'effect', 'explain', 'link', 'mechanism', 'reason', 'relationship']),
  analysis: new Set(['analyse', 'interpret']),
  comparison: new Set(['compare']),
  evaluation: new Set(['evaluate', 'justify']),
  description: new Set(['describe']),
  structure: INLINE_CATEGORY_TERMS.structure,
  task_alignment: INLINE_CATEGORY_TERMS.task_alignment,
  grammar: new Set(['agreement', 'grammar', 'syntax', 'tense']),
  punctuation: new Set(['apostrophe', 'capital', 'comma', 'punctuation']),
  spelling: new Set(['spelling']),
  rhythm: new Set(['rhythm']),
};

const INLINE_EXPANSION_OPERATIONS = new Set([
  'add', 'analyse', 'clarify', 'compare', 'connect', 'develop', 'elaborate',
  'evaluate', 'expand', 'explain', 'include', 'insert', 'justify', 'specify',
  'strengthen', 'support',
]);
const INLINE_REDUCTION_OPERATIONS = new Set([
  'combine', 'condense', 'cut', 'delete', 'drop', 'eliminate', 'omit',
  'remove', 'shorten',
]);

function inlineStem(word: string): string {
  const exact: Record<string, string> = {
    added: 'add',
    adding: 'add',
    analysis: 'analyse',
    analyses: 'analyse',
    analytical: 'analyse',
    analysed: 'analyse',
    analyzes: 'analyse',
    analyzing: 'analyse',
    causal: 'cause',
    clarified: 'clarify',
    clarifying: 'clarify',
    clarity: 'clear',
    compared: 'compare',
    compares: 'compare',
    comparing: 'compare',
    comparison: 'compare',
    comparisons: 'compare',
    condensed: 'condense',
    condensing: 'condense',
    connected: 'connect',
    connecting: 'connect',
    deleted: 'delete',
    deleting: 'delete',
    descriptive: 'describe',
    description: 'describe',
    describes: 'describe',
    developed: 'develop',
    developing: 'develop',
    dropped: 'drop',
    dropping: 'drop',
    elaborated: 'elaborate',
    elaborating: 'elaborate',
    eliminated: 'eliminate',
    eliminating: 'eliminate',
    evaluation: 'evaluate',
    evaluated: 'evaluate',
    evaluates: 'evaluate',
    evaluating: 'evaluate',
    evidential: 'evidence',
    explanation: 'explain',
    explained: 'explain',
    explanatory: 'explain',
    expanded: 'expand',
    expanding: 'expand',
    included: 'include',
    including: 'include',
    inserted: 'insert',
    inserting: 'insert',
    justification: 'justify',
    justified: 'justify',
    omitted: 'omit',
    omitting: 'omit',
    organisation: 'organise',
    organization: 'organise',
    organised: 'organise',
    organized: 'organise',
    removed: 'remove',
    removing: 'remove',
    relationship: 'relationship',
    relationships: 'relationship',
    shortened: 'shorten',
    shortening: 'shorten',
    specified: 'specify',
    specifying: 'specify',
    strengthened: 'strengthen',
    strengthening: 'strengthen',
    supporting: 'support',
    figure: 'evidence',
    figures: 'evidence',
    quotation: 'evidence',
    quotations: 'evidence',
    specific: 'precise',
    statistic: 'evidence',
    statistics: 'evidence',
  };
  if (exact[word]) return exact[word];
  if (word.length > 5 && word.endsWith('ies')) return `${word.slice(0, -3)}y`;
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('s')) return word.slice(0, -1);
  return word;
}

function inlinePlanTokens(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .map(inlineStem)
      .filter((word) => word.length > 2 && !INLINE_PLAN_STOPWORDS.has(word)),
  );
}

function inlineFeatures(tokens: Set<string>): Set<string> {
  const features = new Set<string>();
  for (const [feature, terms] of Object.entries(INLINE_FEATURE_GROUPS)) {
    if ([...terms].some((term) => tokens.has(term))) features.add(feature);
  }
  return features;
}

function inlineHasDirectionConflict(
  commentTokens: Set<string>,
  actionTokens: Set<string>,
): boolean {
  const actionExpands = [...INLINE_EXPANSION_OPERATIONS].some((term) => actionTokens.has(term));
  const actionReduces = [...INLINE_REDUCTION_OPERATIONS].some((term) => actionTokens.has(term));
  const commentExpands = [...INLINE_EXPANSION_OPERATIONS].some((term) => commentTokens.has(term));
  const commentReduces = [...INLINE_REDUCTION_OPERATIONS].some((term) => commentTokens.has(term));

  return (
    (actionExpands && !actionReduces && commentReduces && !commentExpands)
    || (actionReduces && !actionExpands && commentExpands && !commentReduces)
  );
}

function inlineMatchesLinkedAction(
  comment: string,
  linkedActionText: string,
  category: Exclude<InlineCategory, 'strength'>,
): boolean {
  if (!linkedActionText.trim()) return false;
  const commentTokens = inlinePlanTokens(comment);
  const actionTokens = inlinePlanTokens(linkedActionText);
  let shared = 0;
  for (const token of commentTokens) {
    if (actionTokens.has(token)) shared++;
  }
  const categoryTerms = INLINE_CATEGORY_TERMS[category];
  const actionMatchesCategory = [...categoryTerms].some((term) => actionTokens.has(term));
  const commentMatchesCategory = [...categoryTerms].some((term) => commentTokens.has(term));
  return (
    shared >= 1
    && actionMatchesCategory
    && commentMatchesCategory
    && !inlineHasDirectionConflict(commentTokens, actionTokens)
  );
}

function inlineMatchesAcceptedStrength(comment: string, acceptedStrengthText: string): boolean {
  if (!acceptedStrengthText.trim()) return false;
  const commentTokens = inlinePlanTokens(comment);
  const acceptedTokens = inlinePlanTokens(acceptedStrengthText);
  const acceptedFeatures = inlineFeatures(acceptedTokens);
  const commentFeatures = inlineFeatures(commentTokens);
  if (acceptedFeatures.size === 0 || commentFeatures.size === 0) return false;

  let shared = 0;
  for (const token of commentTokens) {
    if (acceptedTokens.has(token)) shared++;
  }
  if (shared === 0) return false;

  // A strength note may restate a validated feature, but it must not append a
  // new praise claim merely because it is pinned to an accepted quote.
  return [...commentFeatures].every((feature) => acceptedFeatures.has(feature));
}

/**
 * Flatten the accepted V2 actions into the semantic records used by the inline
 * gate. Legacy rows fall back to their improvement summaries.
 */
export function inlinePlanTextsFromFeedback(feedback: unknown): string[] {
  if (!feedback || typeof feedback !== 'object') return [];
  const value = feedback as Record<string, any>;
  if (Array.isArray(value.revision_actions)) {
    return value.revision_actions.map((action: any) => [
      action?.summary,
      action?.diagnosis,
      action?.why_it_matters,
      ...(Array.isArray(action?.steps) ? action.steps : []),
      action?.self_check,
      action?.criterion_reference,
    ].filter((item) => typeof item === 'string' && item.trim()).join(' '));
  }
  return Array.isArray(value.improvements?.summary)
    ? value.improvements.summary.filter((item: unknown) => typeof item === 'string')
    : [];
}

export function inlineStrengthPlanTextsFromFeedback(feedback: unknown): string[] {
  if (!feedback || typeof feedback !== 'object') return [];
  const strengths = (feedback as Record<string, any>).anchored_strengths;
  return Array.isArray(strengths)
    ? strengths.map((strength: any) => [
        strength?.why_it_works,
        strength?.keep_doing,
      ].filter((item) => typeof item === 'string' && item.trim()).join(' '))
    : [];
}

/**
 * Preserve the important distinction between a successful provider response
 * that legitimately contains no annotations and a failed provider call.
 * Callers use null as the fail-closed signal before persisting a draft.
 */
export function acceptedInlineAnnotations(
  result: GenerateInlineSuggestionsResult,
): InlineSuggestion[] | null {
  return result.ok ? result.annotations : null;
}

export async function generateInlineSuggestions(
  client: Anthropic | undefined,
  input: GenerateInput,
): Promise<GenerateInlineSuggestionsResult> {
  const system = buildInlineSuggestionsSystemPrompt(input.courseName, input.discipline, input.yearLevel);
  const user = buildInlineSuggestionsUserPrompt({
    taskDescription: input.taskDescription,
    untrustedTask: input.untrustedTask,
    taskVerbs: input.taskVerbs,
    studentText: input.studentText,
    holisticImprovements: input.holisticImprovements,
    strengthEvidenceQuotes: input.strengthEvidenceQuotes,
    strengthPlanTexts: input.strengthPlanTexts,
  });

  let lastError = 'unknown error';
  let qualityRepair = '';
  for (let providerAttempt = 1; providerAttempt <= MAX_PROVIDER_ATTEMPTS; providerAttempt++) {
    try {
      const t0 = Date.now();
      // Keep retry ownership here so the inline pass is bounded to exactly one
      // additional provider attempt. This makes endpoint atomicity predictable.
      const toolResult = await callTool<{ inline_suggestions?: unknown }>({
        client,
        model: 'claude-sonnet-5',
        max_tokens: 2500,
        system,
        user: qualityRepair
          ? `${user}\n\n---\n\nINLINE QUALITY REPAIR:\n${qualityRepair}\nReturn the complete annotation list again. Use exact 4–25 word quotes. Every non-strength note must link to an existing action and reuse key diagnostic language from that action.`
          : user,
        tool: INLINE_SUGGESTIONS_TOOL,
        cacheSystem: true,
        label: providerAttempt === 1 ? 'feedback:inline' : 'feedback:inline:retry',
        retries: 0,
      });
      console.log(
        '[inline-suggestions] provider call OK in',
        (Date.now() - t0) + 'ms',
        'provider_attempt=',
        providerAttempt,
        'stop_reason=',
        toolResult.stop_reason,
      );

      const raw = toolResult.value?.inline_suggestions;
      if (!Array.isArray(raw)) {
        throw new Error('Inline feedback tool returned a malformed annotation list.');
      }

      const annotations = validateAndResolve(
        raw,
        input.studentText,
        input.holisticImprovements,
        input.strengthEvidenceQuotes || [],
        input.strengthPlanTexts || [],
      );
      if (annotations.length === 0 && raw.length > 0) {
        throw new Error(
          `All ${raw.length} inline annotations failed quote, category, safety or plan-link validation.`,
        );
      }
      return { ok: true, annotations };
    } catch (err: any) {
      lastError = err?.message || 'unknown error';
      qualityRepair = /malformed annotation list|annotations failed/i.test(lastError)
        ? lastError
        : '';
      if (providerAttempt < MAX_PROVIDER_ATTEMPTS) {
        console.warn('[inline-suggestions] provider call failed; retrying once:', lastError);
      }
    }
  }

  console.warn('[inline-suggestions] provider call failed after one retry:', lastError);
  return { ok: false, annotations: [], error: lastError };
}

/**
 * Validates each suggestion, resolves its position in the draft, and drops
 * overlaps. Exported for unit testing.
 */
export function validateAndResolve(
  raw: unknown[],
  draft: string,
  linkedActionTexts: string[],
  allowedStrengthQuotes?: string[],
  allowedStrengthPlanTexts?: string[],
): InlineSuggestion[] {
  const resolved: InlineSuggestion[] = [];
  let strengthCount = 0;

  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const s = item as Record<string, unknown>;

    const quote = typeof s.quote === 'string' ? s.quote : null;
    if (!quote || quote.length === 0) continue;
    const quoteWordCount = quote.trim().split(/\s+/).filter(Boolean).length;
    if (quoteWordCount < 4 || quoteWordCount > 25) continue;

    const occurrence = Number.isInteger(s.occurrence) && (s.occurrence as number) > 0
      ? (s.occurrence as number)
      : 1;

    const category = typeof s.category === 'string' && VALID_CATEGORIES.has(s.category)
      ? (s.category as InlineCategory)
      : null;
    if (!category) continue;

    const comment = typeof s.comment === 'string' ? s.comment.trim() : '';
    if (!comment || comment.length > 500 || scanStudentFeedbackSafety(comment).length > 0) continue;
    if (category !== 'strength' && INLINE_RESOLVED_ISSUE_LANGUAGE.test(comment)) continue;

    let linkedIdx: number | null = null;
    if (Number.isInteger(s.linked_improvement_index)) {
      const n = s.linked_improvement_index as number;
      if (n >= 0 && n < linkedActionTexts.length) linkedIdx = n;
    }
    // Strength notes may stand alone. Every improvement note must point to one
    // of the already validated actions; otherwise it is an independent diagnosis
    // and breaks the one-plan contract.
    if (category !== 'strength' && linkedIdx === null) continue;
    if (
      category !== 'strength'
      && !inlineMatchesLinkedAction(
        comment,
        linkedActionTexts[linkedIdx as number] || '',
        category,
      )
    ) {
      continue;
    }
    if (category === 'strength') {
      const approvedIndex = (allowedStrengthQuotes || []).findIndex((approved) =>
        approved.includes(quote) || quote.includes(approved)
      );
      if (approvedIndex < 0) continue;
      if (
        !inlineMatchesAcceptedStrength(
          comment,
          allowedStrengthPlanTexts?.[approvedIndex] || '',
        )
      ) {
        continue;
      }
      if (strengthCount >= 2) continue;
      strengthCount++;
      linkedIdx = null;
    }

    const start = findNthOccurrence(draft, quote, occurrence);
    if (start === -1) continue; // quote not found — drop

    resolved.push({
      quote,
      occurrence,
      category,
      comment,
      linked_improvement_index: linkedIdx,
      start,
      end: start + quote.length,
    });
  }

  return capAndDropOverlaps(resolved).slice(0, MAX_ANNOTATIONS);
}

function findNthOccurrence(text: string, quote: string, n: number): number {
  let idx = -1;
  for (let i = 0; i < n; i++) {
    idx = text.indexOf(quote, idx + 1);
    if (idx === -1) return -1;
  }
  return idx;
}

/**
 * When two annotations overlap in the draft, keep the one with the longer
 * quote (more specific) and drop the shorter. Preserves draft order in output.
 */
function capAndDropOverlaps(items: InlineSuggestion[]): InlineSuggestion[] {
  const byLengthDesc = [...items].sort(
    (a, b) => (b.end - b.start) - (a.end - a.start),
  );

  const kept: InlineSuggestion[] = [];
  for (const candidate of byLengthDesc) {
    const overlaps = kept.some(k => candidate.start < k.end && candidate.end > k.start);
    if (!overlaps) kept.push(candidate);
  }

  return kept.sort((a, b) => a.start - b.start);
}
