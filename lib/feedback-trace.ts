export type TraceStatus = 'applied' | 'not_observed' | 'ignored_conflict' | 'out_of_scope';

export interface SanitisedTeacherTrace {
  guidance: Array<{
    guidance_id: string;
    status: TraceStatus;
    action_id?: string;
    reason?: string;
  }>;
  outcomes: Array<{
    outcome_id: string;
    task_relevance: 'direct' | 'partial' | 'not_operationalised';
    status: 'met' | 'partly_met' | 'not_yet' | 'not_assessable';
    evidence_quote?: string;
    note?: string;
  }>;
}

export interface FeedbackTraceEnvelope {
  schema_version: 1;
  generated_at: string;
  guidance_hash: string | null;
  guidance_references: Array<{
    guidance_id: string;
    source_item_id: string;
    in_scope: boolean;
    visibility: 'safe' | 'private';
  }>;
  outcome_references: Array<{
    outcome_id: string;
    source_outcome_id: string;
    code: string | null;
    descriptor: string | null;
  }>;
  result: SanitisedTeacherTrace | null;
}

export interface TeacherTraceContract {
  guidanceIds?: string[];
  outOfScopeGuidanceIds?: string[];
  ignoredGuidanceIds?: string[];
  unavailableAppliedGuidanceIds?: string[];
  outcomeIds?: string[];
  draft?: string;
  privateText?: string;
  visibleText?: string;
}

export type TeacherTraceValidationResult =
  | { ok: true; value: SanitisedTeacherTrace }
  | { ok: false; errors: string[] };

function cleanText(value: unknown, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim().replace(/\s+/g, ' ');
  return text ? text.slice(0, max) : undefined;
}

function normalTraceId(value: unknown, prefix: 'G' | 'O'): string {
  const text = typeof value === 'string' ? value.trim().toUpperCase() : '';
  return new RegExp(`^${prefix}[1-9]\\d?$`).test(text) ? text : '';
}

function traceWords(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2);
}

/**
 * Private guidance must not be replayed into the model-authored trace either.
 * The trace is teacher-only, but keeping it referential (G# + status/reason)
 * prevents a second, uncontrolled copy of sensitive guidance being persisted.
 */
function privateTraceOverlap(output: string, hidden: string, visible: string): boolean {
  const outputWords = ` ${traceWords(output).join(' ')} `;
  const hiddenWords = traceWords(hidden);
  const visibleWords = ` ${traceWords(visible).join(' ')} `;
  if (!outputWords.trim() || hiddenWords.length < 3) return false;
  for (let index = 0; index <= hiddenWords.length - 3; index++) {
    const phrase = ` ${hiddenWords.slice(index, index + 3).join(' ')} `;
    if (outputWords.includes(phrase) && !visibleWords.includes(phrase)) return true;
  }
  return false;
}

/**
 * Validate a private model trace as a complete audit record. Unlike the
 * sanitizer below, this rejects missing or contradictory rows so generation
 * can be repaired instead of silently persisting a partial trace.
 */
export function validateTeacherTraceContract(
  raw: unknown,
  contract: TeacherTraceContract = {},
): TeacherTraceValidationResult {
  const errors: string[] = [];
  const addError = (message: string) => {
    if (errors.length < 20) errors.push(message);
  };
  const expectedGuidance = new Set(
    (contract.guidanceIds || []).map((id) => normalTraceId(id, 'G')).filter(Boolean),
  );
  const expectedOutcomes = new Set(
    (contract.outcomeIds || []).map((id) => normalTraceId(id, 'O')).filter(Boolean),
  );
  const outOfScope = new Set(
    (contract.outOfScopeGuidanceIds || [])
      .map((id) => normalTraceId(id, 'G'))
      .filter(Boolean),
  );
  const ignored = new Set(
    (contract.ignoredGuidanceIds || [])
      .map((id) => normalTraceId(id, 'G'))
      .filter(Boolean),
  );
  const unavailableApplied = new Set(
    (contract.unavailableAppliedGuidanceIds || [])
      .map((id) => normalTraceId(id, 'G'))
      .filter(Boolean),
  );
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return expectedGuidance.size || expectedOutcomes.size
      ? { ok: false, errors: ['teacher_trace must be an object'] }
      : { ok: true, value: { guidance: [], outcomes: [] } };
  }

  const source = raw as Record<string, unknown>;
  const rawGuidance = source.guidance;
  const guidance: SanitisedTeacherTrace['guidance'] = [];
  const seenGuidance = new Set<string>();
  const validStatuses = new Set<TraceStatus>([
    'applied',
    'not_observed',
    'ignored_conflict',
    'out_of_scope',
  ]);
  if (!Array.isArray(rawGuidance)) {
    addError('teacher_trace.guidance must be an array');
  } else {
    for (const [index, value] of rawGuidance.entries()) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        addError(`teacher_trace.guidance[${index}] must be an object`);
        continue;
      }
      const item = value as Record<string, unknown>;
      const id = normalTraceId(item.guidance_id, 'G');
      const status = item.status as TraceStatus;
      if (!id || !expectedGuidance.has(id)) {
        addError(`teacher_trace.guidance contains unknown id ${id || '(blank)'}`);
        continue;
      }
      if (seenGuidance.has(id)) {
        addError(`teacher_trace.guidance repeats ${id}`);
        continue;
      }
      seenGuidance.add(id);
      if (!validStatuses.has(status)) {
        addError(`teacher_trace.guidance has an invalid status for ${id}`);
        continue;
      }
      if (outOfScope.has(id) && status !== 'out_of_scope') {
        addError(`teacher_trace.guidance must mark ${id} as out_of_scope`);
      } else if (!outOfScope.has(id) && status === 'out_of_scope') {
        addError(`teacher_trace.guidance incorrectly marks ${id} as out_of_scope`);
      } else if (ignored.has(id) && status !== 'ignored_conflict') {
        addError(`teacher_trace.guidance must mark ${id} as ignored_conflict`);
      } else if (status === 'applied' && unavailableApplied.has(id)) {
        addError(`teacher_trace.guidance cannot mark unavailable ${id} as applied`);
      }
      const actionId = cleanText(item.action_id, 3)?.toUpperCase();
      if (actionId && !/^A[1-3]$/.test(actionId)) {
        addError(`teacher_trace.guidance has an invalid action_id for ${id}`);
      }
      const reason = cleanText(item.reason, 240);
      if (
        reason
        && contract.privateText
        && privateTraceOverlap(reason, contract.privateText, contract.visibleText || '')
      ) {
        addError('teacher_trace.guidance reason overlaps private guidance');
      }
      guidance.push({
        guidance_id: id,
        status,
        ...(actionId ? { action_id: actionId } : {}),
        ...(reason ? { reason } : {}),
      });
    }
  }
  for (const id of expectedGuidance) {
    if (!seenGuidance.has(id)) addError(`teacher_trace.guidance is missing ${id}`);
  }

  const rawOutcomes = source.outcomes;
  const outcomes: SanitisedTeacherTrace['outcomes'] = [];
  const seenOutcomes = new Set<string>();
  const relevance = new Set(['direct', 'partial', 'not_operationalised']);
  const alignment = new Set(['met', 'partly_met', 'not_yet', 'not_assessable']);
  if (!Array.isArray(rawOutcomes)) {
    addError('teacher_trace.outcomes must be an array');
  } else {
    for (const [index, value] of rawOutcomes.entries()) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        addError(`teacher_trace.outcomes[${index}] must be an object`);
        continue;
      }
      const item = value as Record<string, unknown>;
      const id = normalTraceId(item.outcome_id, 'O');
      if (!id || !expectedOutcomes.has(id)) {
        addError(`teacher_trace.outcomes contains unknown id ${id || '(blank)'}`);
        continue;
      }
      if (seenOutcomes.has(id)) {
        addError(`teacher_trace.outcomes repeats ${id}`);
        continue;
      }
      seenOutcomes.add(id);
      if (!relevance.has(item.task_relevance as string)) {
        addError(`teacher_trace.outcomes has invalid task_relevance for ${id}`);
        continue;
      }
      if (!alignment.has(item.status as string)) {
        addError(`teacher_trace.outcomes has an invalid status for ${id}`);
        continue;
      }
      const taskRelevance = item.task_relevance as SanitisedTeacherTrace['outcomes'][number]['task_relevance'];
      const status = item.status as SanitisedTeacherTrace['outcomes'][number]['status'];
      const evidenceQuote = cleanText(item.evidence_quote, 400);
      if (taskRelevance === 'not_operationalised' && status !== 'not_assessable') {
        addError(`teacher_trace.outcomes must mark non-operationalised ${id} as not_assessable`);
      }
      if (
        evidenceQuote
        && contract.draft !== undefined
        && !contract.draft.includes(evidenceQuote)
      ) {
        addError(`teacher_trace.outcomes evidence for ${id} is not in the draft`);
      }
      if ((status === 'met' || status === 'partly_met') && !evidenceQuote) {
        addError(`teacher_trace.outcomes needs evidence for ${id}`);
      }
      const note = cleanText(item.note, 350);
      outcomes.push({
        outcome_id: id,
        task_relevance: taskRelevance,
        status,
        ...(evidenceQuote ? { evidence_quote: evidenceQuote } : {}),
        ...(note ? { note } : {}),
      });
    }
  }
  for (const id of expectedOutcomes) {
    if (!seenOutcomes.has(id)) addError(`teacher_trace.outcomes is missing ${id}`);
  }

  return errors.length
    ? { ok: false, errors }
    : { ok: true, value: { guidance, outcomes } };
}

/** Complete deterministic trace for branches that intentionally make no model call. */
export function buildUnobservedTeacherTrace(opts: {
  guidanceReferences?: Array<{
    guidanceId: string;
    inScope: boolean;
  }>;
  ignoredGuidanceIds?: string[];
  outcomeIds?: string[];
}): SanitisedTeacherTrace {
  const ignored = new Set(
    (opts.ignoredGuidanceIds || []).map((id) => id.toUpperCase()),
  );
  return {
    guidance: (opts.guidanceReferences || []).map((item) => ({
      guidance_id: item.guidanceId,
      status: !item.inScope
        ? 'out_of_scope'
        : ignored.has(item.guidanceId.toUpperCase())
          ? 'ignored_conflict'
          : 'not_observed',
    })),
    outcomes: (opts.outcomeIds || []).map((id) => ({
      outcome_id: id,
      task_relevance: 'partial',
      status: 'not_assessable',
    })),
  };
}

/**
 * Pull the private trace out of a model result and return a student-safe copy.
 * Unknown IDs, invented evidence and malformed records are discarded.
 */
export function extractTeacherTrace<T extends Record<string, any>>(
  value: T,
  opts: {
    guidanceIds?: string[];
    outcomeIds?: string[];
    draft?: string;
  } = {},
): { studentValue: Omit<T, 'teacher_trace'>; trace: SanitisedTeacherTrace | null } {
  const raw = value?.teacher_trace;
  const { teacher_trace: _private, ...studentValue } = value || ({} as T);
  if (!raw || typeof raw !== 'object') {
    return { studentValue: studentValue as Omit<T, 'teacher_trace'>, trace: null };
  }

  const restrictGuidance = Array.isArray(opts.guidanceIds);
  const restrictOutcomes = Array.isArray(opts.outcomeIds);
  const allowedGuidance = new Set((opts.guidanceIds || []).map((id) => id.toUpperCase()));
  const allowedOutcomes = new Set((opts.outcomeIds || []).map((id) => id.toUpperCase()));
  const seenGuidance = new Set<string>();
  const guidance: SanitisedTeacherTrace['guidance'] = [];
  const statuses = new Set<TraceStatus>([
    'applied',
    'not_observed',
    'ignored_conflict',
    'out_of_scope',
  ]);

  for (const item of Array.isArray((raw as any).guidance) ? (raw as any).guidance : []) {
    const id = cleanText(item?.guidance_id, 4)?.toUpperCase();
    if (!id || !/^G\d{1,2}$/.test(id) || seenGuidance.has(id)) continue;
    if (restrictGuidance && !allowedGuidance.has(id)) continue;
    if (!statuses.has(item?.status)) continue;
    seenGuidance.add(id);
    const actionId = cleanText(item?.action_id, 3)?.toUpperCase();
    guidance.push({
      guidance_id: id,
      status: item.status,
      ...(actionId && /^A[1-3]$/.test(actionId) ? { action_id: actionId } : {}),
      ...(cleanText(item?.reason, 240) ? { reason: cleanText(item.reason, 240)! } : {}),
    });
  }

  const seenOutcomes = new Set<string>();
  const outcomes: SanitisedTeacherTrace['outcomes'] = [];
  const relevance = new Set(['direct', 'partial', 'not_operationalised']);
  const alignment = new Set(['met', 'partly_met', 'not_yet', 'not_assessable']);
  for (const item of Array.isArray((raw as any).outcomes) ? (raw as any).outcomes : []) {
    const id = cleanText(item?.outcome_id, 4)?.toUpperCase();
    if (!id || !/^O\d{1,2}$/.test(id) || seenOutcomes.has(id)) continue;
    if (restrictOutcomes && !allowedOutcomes.has(id)) continue;
    if (!relevance.has(item?.task_relevance) || !alignment.has(item?.status)) continue;
    const quote = cleanText(item?.evidence_quote, 400);
    if (quote && opts.draft && !opts.draft.includes(quote)) continue;
    if (item.task_relevance === 'not_operationalised' && item.status !== 'not_assessable') continue;
    if ((item.status === 'met' || item.status === 'partly_met') && !quote) continue;
    seenOutcomes.add(id);
    outcomes.push({
      outcome_id: id,
      task_relevance: item.task_relevance,
      status: item.status,
      ...(quote ? { evidence_quote: quote } : {}),
      ...(cleanText(item?.note, 350) ? { note: cleanText(item.note, 350)! } : {}),
    });
  }

  return {
    studentValue: studentValue as Omit<T, 'teacher_trace'>,
    trace: guidance.length || outcomes.length ? { guidance, outcomes } : null,
  };
}

export function buildFeedbackTraceEnvelope(opts: {
  trace: SanitisedTeacherTrace | null;
  guidanceHash?: string | null;
  guidanceReferences?: Array<{
    guidanceId: string;
    sourceItemId: string;
    inScope: boolean;
    visibility: 'safe' | 'private';
  }>;
  outcomeReferences?: Array<{
    promptId: string;
    sourceOutcomeId: string;
    code: string | null;
    descriptor: string | null;
  }>;
}): FeedbackTraceEnvelope {
  return {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    guidance_hash: opts.guidanceHash || null,
    guidance_references: (opts.guidanceReferences || []).map((item) => ({
      guidance_id: item.guidanceId,
      source_item_id: item.sourceItemId,
      in_scope: item.inScope,
      visibility: item.visibility,
    })),
    outcome_references: (opts.outcomeReferences || []).map((item) => ({
      outcome_id: item.promptId,
      source_outcome_id: item.sourceOutcomeId,
      code: item.code,
      descriptor: item.descriptor,
    })),
    result: opts.trace,
  };
}
