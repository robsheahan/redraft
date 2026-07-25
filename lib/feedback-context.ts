/**
 * Shared written-task context formatting for student-facing feedback calls.
 *
 * Keeping this in one place prevents the short-answer and extended-response
 * routes from seeing different versions of the same task. The returned text is
 * prompt context only; callers remain responsible for fencing student-authored
 * fields where required.
 */

export interface WrittenTaskDescriptionInput {
  course?: string | null;
  question: string;
  totalMarks?: number | string | null;
  taskType?: string | null;
  /** Optional shared stem/instructions that sit above an individual question. */
  sharedInstructions?: string | null;
  /** Files exist but have not been extracted into prompt text. */
  unavailableAttachmentNames?: string[];
}

function nonEmpty(value: unknown): string | null {
  const text = typeof value === 'string' ? value.trim() : '';
  return text || null;
}

function markLabel(value: WrittenTaskDescriptionInput['totalMarks']): string | null {
  const marks = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(marks) || marks <= 0) return null;
  return `${marks} mark${marks === 1 ? '' : 's'}`;
}

/** Conservative legacy fallback for tasks created before response format was
 * captured explicitly. The prompt labels this as inferred so it can never
 * override the actual wording of the task. */
export function inferWrittenResponseFormat(
  question: string,
  totalMarks?: number | string | null,
): string {
  const text = String(question || '').toLowerCase();
  const marks = typeof totalMarks === 'number' ? totalMarks : Number(totalMarks);

  if (/\b(analytical essay|essay response|write an? (?:analytical )?essay|extended essay)\b/.test(text)) {
    return 'Analytical essay';
  }
  if (/\b(short[- ]answer|short written response)\b/.test(text)) {
    return 'Short written response';
  }
  if (/\b(imaginative|creative writing|discursive|narrative|short story|poem|script)\b/.test(text)) {
    return 'Imaginative or discursive composition';
  }
  if (/\b(reflection|reflective|rationale)\b/.test(text)) {
    return 'Reflection or rationale';
  }
  if (/\b(practical report|laboratory report|lab report|scientific report)\b/.test(text)) {
    return 'Practical or scientific report';
  }
  if (/\b(report|proposal|recommendation)\b/.test(text)) {
    return 'Report or proposal';
  }
  if (/\b(case study|scenario)\b/.test(text)) {
    return 'Case-study response';
  }
  if (/\b(source [a-z0-9]|sources|extract|stimulus|document|image|table|graph)\b/.test(text)) {
    return 'Source or stimulus analysis';
  }
  if (/\b(comparative|compare the texts|compare and contrast)\b/.test(text)) {
    return 'Comparative response';
  }
  if (/\b(speech|presentation|feature article|letter|blog|editorial)\b/.test(text)) {
    return 'Audience-specific composition';
  }
  if (/\b(design brief|design project|project evaluation|product evaluation)\b/.test(text)) {
    return 'Design or project evaluation';
  }
  if (Number.isFinite(marks) && marks > 0 && marks <= 7) return 'Short written response';
  if (Number.isFinite(marks) && marks >= 8) return 'Extended written response';
  return 'Written response';
}

export function buildWrittenTaskDescription(input: WrittenTaskDescriptionInput): string {
  const sections: string[] = [];
  const course = nonEmpty(input.course);
  const sharedInstructions = nonEmpty(input.sharedInstructions);
  const explicitTaskType = nonEmpty(input.taskType);
  const marks = markLabel(input.totalMarks);
  const unavailableAttachmentNames = (input.unavailableAttachmentNames || [])
    .map(nonEmpty)
    .filter((name): name is string => !!name)
    .slice(0, 10);

  if (course) sections.push(`COURSE:\n${course}`);
  if (sharedInstructions) {
    sections.push(`SHARED TASK INSTRUCTIONS:\n${sharedInstructions}`);
  }
  sections.push(`QUESTION${marks ? ` (${marks})` : ''}:\n${String(input.question || '').trim()}`);
  if (explicitTaskType) {
    sections.push(`RESPONSE FORMAT:\n${explicitTaskType}`);
  } else {
    sections.push(
      `RESPONSE FORMAT (INFERRED FROM THE TASK — use cautiously and never override explicit wording):\n` +
      inferWrittenResponseFormat(input.question, input.totalMarks),
    );
  }
  if (unavailableAttachmentNames.length) {
    sections.push(
      `CONTEXT LIMIT — ATTACHMENT CONTENT IS NOT AVAILABLE TO THE FEEDBACK ENGINE:\n` +
      `${unavailableAttachmentNames.join(', ')}\n` +
      `Do not assess claims, quotations, data or visual features that depend on these files. ` +
      `State that source-dependent accuracy is not assessable from the material provided.`,
    );
  }

  return sections.join('\n\n');
}
