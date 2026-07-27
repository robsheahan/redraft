import type { StructuredRubric } from './parse-rubric-with-ai.js';

export interface CriterionMark {
  name: string;
  mark: number;
  max: number | null;
}

export function parseCriterionMaximum(range: unknown): number | null {
  if (typeof range !== 'string') return null;
  const normal = range.replace(/[–—]/g, '-');
  const pair = normal.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
  if (pair) {
    const max = Math.max(Number(pair[1]), Number(pair[2]));
    return Number.isFinite(max) ? max : null;
  }
  const single = normal.match(/(\d+(?:\.\d+)?)/);
  return single ? Number(single[1]) : null;
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function validateTotalMark(
  mark: unknown,
  taskTotal: unknown,
): string | null {
  if (mark === null || mark === undefined) return null;
  if (!finiteNonNegative(mark)) return 'total_mark must be a non-negative number.';
  if (taskTotal === null || taskTotal === undefined || taskTotal === '') return null;
  const maximum = Number(taskTotal);
  if (Number.isFinite(maximum) && maximum >= 0 && mark > maximum) {
    return `total_mark cannot exceed the task total of ${maximum}.`;
  }
  return null;
}

export function validateCriterionMarks(
  raw: unknown,
  rubric: unknown,
  taskTotal: unknown,
): { marks: CriterionMark[]; total: number } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'criterion_marks must be an array for a criterion rubric.' };
  const structured = rubric as StructuredRubric | null;
  if (!structured || structured.format !== 'criterion' || !Array.isArray(structured.criteria)) {
    return { error: 'This submission does not have a valid criterion rubric.' };
  }

  const byName = new Map<string, number | null>();
  for (const criterion of structured.criteria) {
    const name = String(criterion.name || '').trim();
    if (!name) return { error: 'The stored rubric contains an unnamed criterion.' };
    if (byName.has(name)) {
      return { error: `The stored rubric contains duplicate criterion "${name}". Edit the task criteria before marking.` };
    }
    byName.set(name, parseCriterionMaximum(criterion.range));
  }
  const seen = new Set<string>();
  const marks: CriterionMark[] = [];
  for (const item of raw) {
    const name = typeof item?.name === 'string' ? item.name.trim() : '';
    if (!name || !byName.has(name)) return { error: 'criterion_marks contains an unknown criterion.' };
    if (seen.has(name)) return { error: `criterion_marks contains duplicate criterion "${name}".` };
    if (!finiteNonNegative(item?.mark)) return { error: `Enter a non-negative mark for "${name}".` };
    const max = byName.get(name) ?? null;
    if (max !== null && item.mark > max) {
      return { error: `"${name}" cannot exceed ${max} marks.` };
    }
    seen.add(name);
    marks.push({ name, mark: item.mark, max });
  }
  if (marks.length !== byName.size) {
    return { error: 'Enter a mark for every criterion before saving.' };
  }

  const total = marks.reduce((sum, item) => sum + item.mark, 0);
  const totalError = validateTotalMark(total, taskTotal);
  if (totalError) return { error: totalError };
  return { marks, total };
}

export function validateBandMark(
  rawCriterionMarks: unknown,
  totalMark: unknown,
  taskTotal: unknown,
  rubric?: unknown,
): string | null {
  if (!rawCriterionMarks || typeof rawCriterionMarks !== 'object' || Array.isArray(rawCriterionMarks)) {
    return 'criterion_marks must contain the selected overall mark for a band rubric.';
  }
  const storedMark = (rawCriterionMarks as any).mark;
  if (!finiteNonNegative(storedMark)) {
    return 'The selected rubric mark must be a non-negative number.';
  }
  if (totalMark !== null && totalMark !== undefined && !finiteNonNegative(totalMark)) {
    return 'total_mark must be a non-negative number.';
  }
  if (typeof totalMark === 'number' && storedMark !== totalMark) {
    return 'The rubric mark and total mark must match.';
  }
  const totalError = validateTotalMark(storedMark, taskTotal);
  if (totalError) return totalError;

  const structured = rubric as StructuredRubric | null;
  if (structured?.format === 'band' && Array.isArray(structured.bands)) {
    const numericRanges = structured.bands
      .map((band) => parseBandBounds(band.range))
      .filter((bounds): bounds is { min: number; max: number } => bounds !== null);
    if (
      numericRanges.length
      && !numericRanges.some((bounds) => storedMark >= bounds.min && storedMark <= bounds.max)
    ) {
      return 'The selected mark does not fall within any band in this rubric.';
    }
  }
  return null;
}

function parseBandBounds(range: unknown): { min: number; max: number } | null {
  if (typeof range !== 'string') return null;
  const normal = range.replace(/[–—]/g, '-');
  const pair = normal.match(/(\d+(?:\.\d+)?)\s*(?:-|to)\s*(\d+(?:\.\d+)?)/i);
  if (pair) {
    const first = Number(pair[1]);
    const second = Number(pair[2]);
    if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
    return { min: Math.min(first, second), max: Math.max(first, second) };
  }
  const single = normal.match(/^\s*(\d+(?:\.\d+)?)\s*(?:marks?)?\s*$/i);
  if (!single) return null;
  const mark = Number(single[1]);
  return Number.isFinite(mark) ? { min: mark, max: mark } : null;
}
