import { wrapUntrusted } from "../lib/prompt-safety.js";

interface InlineSuggestionsUserInput {
  taskDescription: string;
  /** Own-task briefs were typed by the student and must remain fenced. */
  untrustedTask?: boolean;
  taskVerbs?: string[];
  studentText: string;
  holisticImprovements: string[];
  strengthEvidenceQuotes?: string[];
  strengthPlanTexts?: string[];
}

export function buildInlineSuggestionsUserPrompt(input: InlineSuggestionsUserInput): string {
  const verbLine = input.taskVerbs && input.taskVerbs.length > 0
    ? `KEY TERM${input.taskVerbs.length > 1 ? 'S' : ''}: ${input.taskVerbs.join(', ')}\n\n`
    : '';

  // Improvements are model-written (Pass 1) and replayed here — fence them.
  const improvementsBlock = input.holisticImprovements.length > 0
    ? wrapUntrusted('prior_improvements', input.holisticImprovements.map((s, i) => `[${i}] ${s}`).join('\n'))
    : '(none — the holistic pass did not list specific improvements)';
  const taskBlock = input.untrustedTask
    ? wrapUntrusted('student_task_brief', input.taskDescription)
    : input.taskDescription;
  const strengthsBlock = input.strengthEvidenceQuotes && input.strengthEvidenceQuotes.length
    ? wrapUntrusted(
        'validated_strength_quotes',
        input.strengthEvidenceQuotes.map((quote, index) =>
          `[${index}] QUOTE: ${quote}\nACCEPTED STRENGTH: ${input.strengthPlanTexts?.[index] || ''}`
        ).join('\n\n'),
      )
    : '(none — do not add a strength annotation)';

  return `ASSESSMENT TASK:
${taskBlock}

${verbLine}VALIDATED REVISION ACTIONS — full action text (use these 0-based indices for linked_improvement_index):
${improvementsBlock}

VALIDATED STRENGTH EVIDENCE — a strength annotation may only use a quote and the accepted feature paired here:
${strengthsBlock}

---

STUDENT'S DRAFT (annotate this):
${wrapUntrusted('student_draft', input.studentText)}

---

Produce inline annotations. Exact quotes only, 4-25 words each. Up to 6 annotations, prioritised by impact. Include no more than two strengths, drawn only from the validated strength evidence above; the praise must reuse key language from the paired accepted strength and cannot praise a different feature. Every issue note must make one of the supplied revision actions concrete, use its index, and reuse key diagnostic language from that action. Introduce no new diagnosis or strength. Return JSON only — no prose outside the JSON object.`;
}
