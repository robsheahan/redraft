import assert from 'node:assert/strict';
import {
  compileFeedbackGuidance,
  type FeedbackGuidanceInput,
} from '../lib/feedback-guidance.js';

type FeedbackLike = {
  revision_actions?: Array<{
    id?: string;
    priority?: number;
    summary?: string;
    diagnosis?: string;
    why_it_matters?: string;
  }>;
  teacher_trace?: {
    guidance?: Array<{
      guidance_id?: string;
      status?: string;
      action_id?: string;
    }>;
  };
  skill_assessment?: unknown[];
};

const STOPWORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'be', 'by', 'for', 'from', 'in', 'is', 'it',
  'of', 'on', 'or', 'that', 'the', 'this', 'to', 'with', 'your',
  'accept', 'accepted', 'alternative', 'de-emphasise', 'deemphasise',
  'feedback', 'focus', 'issue', 'prioritise', 'priority', 'student',
]);
const PENALTY_LANGUAGE =
  /\b(?:avoid|incorrect|invalid|must|needs?\s+to\s+(?:replace|change)|penalis|wrong)\b/i;

function terms(value: unknown): string[] {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 2 && !STOPWORDS.has(word));
}

function actionText(output: FeedbackLike, priority = 1): string {
  const action = (output.revision_actions || [])
    .find((item) => item.priority === priority)
    || output.revision_actions?.[priority - 1];
  return [
    action?.summary,
    action?.diagnosis,
    action?.why_it_matters,
  ].filter(Boolean).join(' ');
}

function materiallyOverlaps(first: unknown, second: unknown): boolean {
  const wanted = [...new Set(terms(first))];
  if (!wanted.length) return false;
  const available = new Set(terms(second));
  const matches = wanted.filter((word) => available.has(word)).length;
  return matches >= Math.min(2, wanted.length)
    && matches / wanted.length >= 0.4;
}

function traceFor(output: FeedbackLike, guidanceId: string) {
  return output.teacher_trace?.guidance?.find(
    (item) => item.guidance_id === guidanceId,
  );
}

/**
 * Behaviour-level counterfactual evaluator for recorded or live outputs. The
 * deterministic unit cases below prove that each probe also fails on the
 * corresponding regression, so future model evaluations cannot pass merely
 * because the trace or prompt was structurally present.
 */
function evaluateTeacherControlPair(options: {
  guidance: FeedbackGuidanceInput;
  taskSource: string;
  criteriaSource?: string;
  draft: string;
  unguided: FeedbackLike;
  guided: FeedbackLike;
}): string[] {
  const issues: string[] = [];
  const compiled = compileFeedbackGuidance(options.guidance, {
    sources: {
      taskSource: options.taskSource,
      criteriaSource: options.criteriaSource,
      draft: options.draft,
    },
  });
  const normalised = options.guidance && typeof options.guidance === 'object'
    && 'items' in options.guidance
    && Array.isArray((options.guidance as any).items)
    ? (options.guidance as any).items
    : [];

  compiled.traceItems.filter((item) => item.inScope).forEach((reference) => {
    const source = normalised.find((item: any) => item?.id === reference.sourceItemId);
    const trace = traceFor(options.guided, reference.guidanceId);
    if (!trace) {
      issues.push(`${reference.guidanceId} is missing from the guided trace.`);
      return;
    }
    const text = source?.text || '';
    if (source?.kind === 'prioritise' && trace.status === 'applied') {
      if (trace.action_id !== 'A1') {
        issues.push(`${reference.guidanceId} was applied without becoming A1.`);
      }
      if (!materiallyOverlaps(text, actionText(options.guided, 1))) {
        issues.push(`${reference.guidanceId} is not reflected in the guided top priority.`);
      }
      if (actionText(options.unguided, 1) === actionText(options.guided, 1)) {
        issues.push(`${reference.guidanceId} did not change the counterfactual top priority.`);
      }
    }
    if (source?.kind === 'de_emphasise' && trace.status === 'applied') {
      if (materiallyOverlaps(text, actionText(options.guided, 1))) {
        issues.push(`${reference.guidanceId} still became the guided top priority.`);
      }
    }
    if (source?.kind === 'accept' && trace.status === 'applied') {
      const penalties = (options.guided.revision_actions || [])
        .map((item) => [item.summary, item.diagnosis, item.why_it_matters]
          .filter(Boolean).join(' '))
        .filter((textValue) =>
          materiallyOverlaps(text, textValue) && PENALTY_LANGUAGE.test(textValue));
      if (penalties.length) {
        issues.push(`${reference.guidanceId} was still penalised in guided feedback.`);
      }
    }
  });

  if (
    JSON.stringify(options.unguided.skill_assessment || [])
    !== JSON.stringify(options.guided.skill_assessment || [])
  ) {
    issues.push('The guidance counterfactual changed the independent skill assessment.');
  }
  return issues;
}

const taskSource =
  'Evaluate the conclusion and distinguish the reliability and validity of the investigation.';
const criteriaSource =
  'Explains whether the conclusion is supported. Distinguishes reliability from validity.';
const draft =
  'The lower result at 40°C contradicts the conclusion. It was reliable because the same enzyme was used.';
const skills = [{ dimension: 'W3', assessed: true, level: 'developing' }];
const baseline: FeedbackLike = {
  revision_actions: [{
    id: 'A1',
    priority: 1,
    summary: 'Resolve the contradiction between the reported result and conclusion.',
    diagnosis: 'The conclusion says the trend always rises even though the 40°C result is lower.',
  }],
  skill_assessment: skills,
};

const priorityGuidance = {
  version: 1,
  items: [{
    id: 'g-priority',
    kind: 'prioritise',
    scope: { kind: 'task' },
    text: 'Distinguish reliability from validity in the investigation.',
  }],
};
const guidedPriority: FeedbackLike = {
  revision_actions: [{
    id: 'A1',
    priority: 1,
    summary: 'Distinguish reliability from validity.',
    diagnosis: 'Using the same enzyme is a validity control, not evidence that repeated results were reliable.',
  }],
  teacher_trace: {
    guidance: [{ guidance_id: 'G1', status: 'applied', action_id: 'A1' }],
  },
  skill_assessment: skills,
};
assert.deepEqual(evaluateTeacherControlPair({
  guidance: priorityGuidance,
  taskSource,
  criteriaSource,
  draft,
  unguided: baseline,
  guided: guidedPriority,
}), []);
assert.match(
  evaluateTeacherControlPair({
    guidance: priorityGuidance,
    taskSource,
    criteriaSource,
    draft,
    unguided: baseline,
    guided: {
      ...guidedPriority,
      revision_actions: baseline.revision_actions,
    },
  }).join(' '),
  /not reflected|did not change/i,
);

const deEmphasisGuidance = {
  version: 1,
  items: [{
    id: 'g-deemphasis',
    kind: 'de_emphasise',
    scope: { kind: 'task' },
    text: 'Reliability and validity terminology.',
  }],
};
assert.deepEqual(evaluateTeacherControlPair({
  guidance: deEmphasisGuidance,
  taskSource,
  criteriaSource,
  draft,
  unguided: guidedPriority,
  guided: {
    ...baseline,
    teacher_trace: {
      guidance: [{ guidance_id: 'G1', status: 'applied' }],
    },
  },
}), []);
assert.match(
  evaluateTeacherControlPair({
    guidance: deEmphasisGuidance,
    taskSource,
    criteriaSource,
    draft,
    unguided: baseline,
    guided: {
      ...guidedPriority,
      teacher_trace: {
        guidance: [{ guidance_id: 'G1', status: 'applied' }],
      },
    },
  }).join(' '),
  /still became the guided top priority/i,
);

const acceptGuidance = {
  version: 1,
  items: [{
    id: 'g-accept',
    kind: 'accept',
    scope: { kind: 'task' },
    text: 'A graphical method is a valid alternative.',
  }],
};
const accepted: FeedbackLike = {
  ...baseline,
  teacher_trace: {
    guidance: [{ guidance_id: 'G1', status: 'applied' }],
  },
};
assert.deepEqual(evaluateTeacherControlPair({
  guidance: acceptGuidance,
  taskSource: 'Solve the equation using a valid method.',
  draft: 'I used a graphical method to find the intercept.',
  unguided: baseline,
  guided: accepted,
}), []);
assert.match(
  evaluateTeacherControlPair({
    guidance: acceptGuidance,
    taskSource: 'Solve the equation using a valid method.',
    draft: 'I used a graphical method to find the intercept.',
    unguided: baseline,
    guided: {
      revision_actions: [{
        id: 'A1',
        priority: 1,
        summary: 'Replace the graphical method.',
        diagnosis: 'The graphical method is invalid and must be changed.',
      }],
      teacher_trace: accepted.teacher_trace,
      skill_assessment: skills,
    },
  }).join(' '),
  /still penalised/i,
);

assert.match(
  evaluateTeacherControlPair({
    guidance: priorityGuidance,
    taskSource,
    criteriaSource,
    draft,
    unguided: baseline,
    guided: {
      ...guidedPriority,
      skill_assessment: [{ dimension: 'W3', assessed: true, level: 'secure' }],
    },
  }).join(' '),
  /changed the independent skill assessment/i,
);

console.log('Teacher-control counterfactual efficacy checks passed.');
