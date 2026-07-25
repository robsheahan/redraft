export type MathsWorkingLine = {
  math: string;
  reasoning?: string;
};

export type MathsPartWorking = {
  part_id: string;
  working_lines: MathsWorkingLine[];
  input_mode: 'structured' | 'freeform' | 'talkthrough' | 'photo';
};

type AuthoredMathsPart = {
  id: string;
  label?: string | null;
};

function sanitiseInputMode(value: unknown): MathsPartWorking['input_mode'] {
  return value === 'freeform' || value === 'talkthrough' || value === 'photo'
    ? value
    : 'structured';
}

export function sanitiseMathsWorkingLines(input: unknown): MathsWorkingLine[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((raw): MathsWorkingLine | null => {
      if (!raw || typeof raw !== 'object') return null;
      const line = raw as Record<string, unknown>;
      const math = typeof line.math === 'string' ? line.math.trim() : '';
      const reasoning = typeof line.reasoning === 'string'
        ? line.reasoning.trim().slice(0, 1500)
        : '';
      if (!math && !reasoning) return null;
      return { math, ...(reasoning ? { reasoning } : {}) };
    })
    .filter((line): line is MathsWorkingLine => line !== null);
}

export function sanitiseMathsPartWorking(input: unknown): MathsPartWorking[] {
  if (!Array.isArray(input)) return [];
  return input
    .map((raw): MathsPartWorking | null => {
      if (!raw || typeof raw !== 'object') return null;
      const part = raw as Record<string, unknown>;
      const partId = typeof part.part_id === 'string'
        ? part.part_id.trim().slice(0, 200)
        : '';
      if (!partId) return null;
      return {
        part_id: partId,
        working_lines: sanitiseMathsWorkingLines(part.working_lines),
        input_mode: sanitiseInputMode(part.input_mode),
      };
    })
    .filter((part): part is MathsPartWorking => part !== null);
}

/**
 * Keep only authored part ids, in authored order, and include blank authored
 * parts. This mirrors the feedback endpoint and prevents stale/forged ids from
 * becoming the stored source of truth.
 */
export function alignMathsPartWorking(
  submitted: MathsPartWorking[],
  authoredParts: AuthoredMathsPart[],
): MathsPartWorking[] {
  const submittedById = new Map(submitted.map((part) => [part.part_id, part]));
  return authoredParts.map((part) => {
    const submittedPart = submittedById.get(part.id);
    return {
      part_id: part.id,
      working_lines: submittedPart?.working_lines || [],
      input_mode: submittedPart?.input_mode || 'structured',
    };
  });
}

export function flattenMathsWorkingLines(lines: MathsWorkingLine[]): string {
  return lines
    .map((line, index) =>
      `Line ${index + 1}: ${line.math || '(no symbolic line)'}` +
      (line.reasoning ? `\nReasoning: ${line.reasoning}` : ''),
    )
    .join('\n');
}

export function flattenMathsPartWorking(
  parts: MathsPartWorking[],
  authoredParts: AuthoredMathsPart[],
): string {
  const labels = new Map(authoredParts.map((part) => [part.id, part.label || part.id]));
  return parts
    .map((part) => {
      const working = flattenMathsWorkingLines(part.working_lines);
      return `${labels.get(part.part_id) || part.part_id}\n${working || '(no working)'}`;
    })
    .join('\n\n');
}
