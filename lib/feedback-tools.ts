/**
 * Tool schemas for forced structured output.
 *
 * Each Anthropic call below is invoked with `tool_choice: { type: 'tool',
 * name }`, so the model is required to return its answer as the tool's
 * input — guaranteed valid JSON conforming to the schema. This replaces the
 * previous "ask for JSON in the prompt + regex/brace-walk + JSON.parse"
 * pipeline, which occasionally produced unparseable output (see
 * generate-feedback.ts before tool-use refactor).
 */

import type Anthropic from '@anthropic-ai/sdk';
import { buildSkillAssessmentSchema, type SkillFamily } from '../data/skill-taxonomy.js';

type Tool = Anthropic.Messages.Tool;

/**
 * Private audit trail emitted by the feedback model and stripped before the
 * student response is returned. It lets the teacher see whether scoped
 * guidance/outcomes affected the diagnosis without exposing private text.
 */
const TEACHER_TRACE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    guidance: {
      type: 'array',
      minItems: 0,
      maxItems: 20,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          guidance_id: { type: 'string', pattern: '^G[0-9]{1,2}$' },
          status: {
            type: 'string',
            enum: ['applied', 'not_observed', 'ignored_conflict', 'out_of_scope'],
          },
          action_id: { type: 'string', pattern: '^A[1-3]$' },
          reason: { type: 'string', minLength: 1, maxLength: 240 },
        },
        required: ['guidance_id', 'status'],
      },
    },
    outcomes: {
      type: 'array',
      minItems: 0,
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        properties: {
          outcome_id: { type: 'string', pattern: '^O[0-9]{1,2}$' },
          task_relevance: {
            type: 'string',
            enum: ['direct', 'partial', 'not_operationalised'],
          },
          status: {
            type: 'string',
            enum: ['met', 'partly_met', 'not_yet', 'not_assessable'],
          },
          evidence_quote: { type: 'string', maxLength: 400 },
          note: { type: 'string', minLength: 1, maxLength: 350 },
        },
        required: ['outcome_id', 'task_relevance', 'status'],
      },
    },
  },
  required: ['guidance', 'outcomes'],
} as const;

export const HOLISTIC_FEEDBACK_TOOL: Tool = {
  name: 'provide_feedback',
  description:
    'Return one evidence-grounded formative diagnosis of the student draft. Every strength and revision action is anchored to the draft or an explicit missing task requirement.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      feedback_version: {
        type: 'integer',
        enum: [2],
        description: 'Schema version. Always 2.',
      },
      revision_progress: {
        type: 'object',
        additionalProperties: false,
        description: 'Progress against earlier feedback. On Draft 1 use is_revision=false and two empty arrays.',
        properties: {
          is_revision: { type: 'boolean' },
          resolved: {
            type: 'array',
            minItems: 0,
            maxItems: 3,
            items: { type: 'string', minLength: 1, maxLength: 350 },
            description: 'Specific earlier issues visibly fixed in the current text.',
          },
          still_working: {
            type: 'array',
            minItems: 0,
            maxItems: 3,
            items: { type: 'string', minLength: 1, maxLength: 350 },
            description: 'Earlier issues that remain or are only partly resolved.',
          },
        },
        required: ['is_revision', 'resolved', 'still_working'],
      },
      anchored_strengths: {
        type: 'array',
        minItems: 0,
        maxItems: 2,
        description: 'Zero to two genuine strengths. Never pad weak or incomplete work with invented praise.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            evidence_quote: {
              type: 'string',
              minLength: 1,
              maxLength: 400,
              description: 'An exact, character-for-character quote copied from the student draft.',
            },
            why_it_works: {
              type: 'string',
              minLength: 1,
              maxLength: 500,
              description: 'Why this exact choice helps answer the task.',
            },
            keep_doing: {
              type: 'string',
              minLength: 1,
              maxLength: 240,
              description: 'A short instruction identifying what the student should preserve.',
            },
          },
          required: ['evidence_quote', 'why_it_works', 'keep_doing'],
        },
      },
      task_alignment: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: {
            type: 'string',
            enum: ['met', 'partly_met', 'not_yet', 'not_assessable'],
          },
          summary: {
            type: 'string',
            minLength: 1,
            maxLength: 500,
            description: 'Plain-language judgement of how fully the response performs the explicit task.',
          },
          evidence_quote: {
            type: 'string',
            maxLength: 400,
            description: 'Optional exact quote from the draft that best demonstrates the alignment judgement.',
          },
        },
        required: ['status', 'summary'],
      },
      revision_actions: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        description: 'The one to three highest-leverage, non-overlapping changes, ordered by priority.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: {
              type: 'string',
              pattern: '^A[1-3]$',
              description: 'Stable action ID in priority order: A1, A2 or A3.',
            },
            priority: { type: 'integer', minimum: 1, maximum: 3 },
            summary: {
              type: 'string',
              minLength: 1,
              maxLength: 220,
              description: 'Specific diagnosis plus revision direction; never a generic instruction such as “add more detail”.',
            },
            anchor: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: {
                  type: 'string',
                  enum: ['quote', 'missing_requirement', 'whole_response'],
                },
                text: {
                  type: 'string',
                  minLength: 1,
                  maxLength: 500,
                  description: 'Exact draft quote, exact task requirement, or a precise whole-response location.',
                },
                occurrence: {
                  type: 'integer',
                  minimum: 1,
                  description: 'For a repeated quote, which occurrence in the draft this means.',
                },
              },
              required: ['kind', 'text'],
            },
            diagnosis: {
              type: 'string',
              minLength: 1,
              maxLength: 700,
              description: 'What is happening at the anchor and what is missing or insecure.',
            },
            why_it_matters: {
              type: 'string',
              minLength: 1,
              maxLength: 500,
              description: 'Why fixing this would improve the response to this specific task.',
            },
            steps: {
              type: 'array',
              minItems: 1,
              maxItems: 3,
              items: { type: 'string', minLength: 1, maxLength: 350 },
              description: 'Concrete revision operations. Do not supply task-specific claims, evidence or replacement wording.',
            },
            self_check: {
              type: 'string',
              minLength: 1,
              maxLength: 350,
              description: 'A question the student can use to check whether this change worked.',
            },
            criterion_reference: {
              type: 'string',
              maxLength: 300,
              description: 'Optional plain-language criterion or explicit task component this action addresses.',
            },
          },
          required: ['id', 'priority', 'summary', 'anchor', 'diagnosis', 'why_it_matters', 'steps', 'self_check'],
        },
      },
      criteria_alignment: {
        type: 'array',
        minItems: 0,
        maxItems: 12,
        description: 'One concise status for each supplied criterion or distinct quality dimension. Empty only when no criteria were supplied.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            criterion_id: {
              type: 'string',
              pattern: '^[CD][0-9]{1,2}$',
              description: 'Copy the stable C# or D# identifier supplied with this criterion.',
            },
            requirement: {
              type: 'string',
              minLength: 1,
              maxLength: 400,
              description: 'Plain-language criterion or quality dimension; never include a band, grade or mark range.',
            },
            status: {
              type: 'string',
              enum: ['met', 'partly_met', 'not_yet', 'not_assessable'],
            },
            evidence_quote: {
              type: 'string',
              maxLength: 400,
              description: 'Optional exact quote copied from the draft.',
            },
            feedback: {
              type: 'string',
              minLength: 1,
              maxLength: 600,
              description: 'Evidence-grounded reason and, where needed, a concise revision direction.',
            },
          },
          required: ['criterion_id', 'requirement', 'status', 'feedback'],
        },
      },
      overall: {
        type: 'object',
        additionalProperties: false,
        properties: {
          summary: { type: 'string', minLength: 1, maxLength: 300 },
          detail: { type: 'string', minLength: 1, maxLength: 800 },
        },
        required: ['summary', 'detail'],
      },
      submission_check: {
        type: 'string',
        minLength: 1,
        maxLength: 400,
        description: 'One final task-specific self-check that does not reveal or write the answer.',
      },
      teacher_trace: {
        ...TEACHER_TRACE_SCHEMA,
        description:
          'Private audit metadata. Record how supplied G# guidance and O# outcomes affected the diagnosis. Never copy private guidance text here.',
      },
      // Captured for the ProofReady skill database — pulled out server-side and
      // never shown to the student. Listed last so a max_tokens truncation
      // drops it before any student-facing field.
      skill_assessment: buildSkillAssessmentSchema('writing'),
    },
    required: [
      'feedback_version',
      'revision_progress',
      'anchored_strengths',
      'task_alignment',
      'revision_actions',
      'criteria_alignment',
      'overall',
      'submission_check',
      'teacher_trace',
      'skill_assessment',
    ],
  },
};

export const CRITERIA_CHECK_TOOL: Tool = {
  name: 'provide_criteria_feedback',
  description: 'Return per-criterion strengths and improvements for every marking criterion supplied.',
  input_schema: {
    type: 'object',
    properties: {
      criteria_feedback: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            criterion: { type: 'string' },
            strengths: { type: 'string' },
            improvements: { type: 'string' },
          },
          required: ['criterion', 'strengths', 'improvements'],
        },
      },
    },
    required: ['criteria_feedback'],
  },
};

export const INLINE_SUGGESTIONS_TOOL: Tool = {
  name: 'provide_inline_suggestions',
  description:
    'Return inline annotations anchored to exact verbatim quotes from the draft. Each quote MUST appear in the draft character-for-character — quotes that do not match are dropped.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      inline_suggestions: {
        type: 'array',
        minItems: 0,
        maxItems: 6,
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            quote: {
              type: 'string',
              description: 'Exact verbatim substring of the draft that this annotation anchors to.',
            },
            occurrence: {
              type: 'integer',
              minimum: 1,
              description: 'Which occurrence of the quote in the draft this annotation refers to (1-indexed).',
            },
            category: {
              type: 'string',
              enum: ['strength', 'clarity', 'evidence', 'depth', 'structure', 'task_alignment', 'mechanics'],
            },
            comment: { type: 'string', minLength: 1, maxLength: 500 },
            linked_improvement_index: {
              type: 'integer',
              minimum: 0,
              description: 'Optional 0-based index into the holistic improvements list, when this annotation directly supports one of them.',
            },
          },
          required: ['quote', 'occurrence', 'category', 'comment'],
        },
      },
    },
    required: ['inline_suggestions'],
  },
};

// Maths feedback tools — used by /api/generate-maths-feedback.
//
// MATHS_PER_LINE_DIAGNOSTIC_TOOL is Pass B: walks each line of the
// student's structured working ({ math }) and returns a typed
// chip per line PLUS a list of "step_missing" chips that surface
// between lines where the marking guideline expects a step the
// student skipped.
//
// MATHS_HOLISTIC_TOOL is Pass C: marker-voice comment in three fields
// (what_youve_done_well, top_priority, improvements). No verb_check
// section — verb misreads surface as per-line `verb_mismatch`
// annotations in Pass B.

export const MATHS_PER_LINE_DIAGNOSTIC_TOOL: Tool = {
  name: 'provide_maths_diagnostic',
  description:
    "Walk the student's structured working line by line. For each line, return a typed status + comment. Additionally, surface step_missing chips for any mark-bearing step the student skipped — these sit BETWEEN lines in the rendered output.",
  input_schema: {
    type: 'object',
    properties: {
      line_annotations: {
        type: 'array',
        description: "One entry per line of the student's working, in order.",
        items: {
          type: 'object',
          properties: {
            line_index: {
              type: 'integer',
              minimum: 0,
              description: '0-based index of the student line this annotation refers to.',
            },
            math_status: {
              type: 'string',
              enum: ['ok', 'ok_following_through', 'slip', 'error'],
              description:
                "'ok' = line follows correctly from prior lines and notation is sound. 'ok_following_through' = line is internally consistent with a wrong earlier line (apply follow-through credit). 'slip' = small notation/arithmetic issue. 'error' = substantive math error originating on this line.",
            },
            category: {
              type: 'string',
              enum: [
                'ok',
                'notation_equals_abuse',
                'notation_other',
                'missing_constant',
                'algebra_sign',
                'algebra_distribution',
                'algebra_index_law',
                'arithmetic',
                'method_choice',
                'justification_missing',
                'verb_mismatch',
                'precision_wrong',
                'premature_rounding',
                'unit_missing',
                'context_missing',
                'variable_confusion',
                'domain_restriction_missing',
                'transcription_error',
                'reference_sheet_misuse',
                'incomplete_answer',
                'statistical_interpretation',
                'other',
              ],
              description: 'Primary error category. Use "ok" only when math_status is ok and there is nothing to flag. Stage 4/5 vs Stage 6 calibration is in the system prompt — pick from the categories the prompt tells you are in-scope for the student\'s stage.',
            },
            comment: {
              type: 'string',
              description: 'One or two sentences explaining the diagnosis. Address the student directly ("you", "your"). NEVER reveal the correct answer or the next step.',
            },
          },
          required: ['line_index', 'math_status', 'category', 'comment'],
        },
      },
      step_gaps: {
        type: 'array',
        maxItems: 61,
        description: "Steps the student skipped that are independently required by the visible question or by mathematical completeness of the student's own method, expressed as chips inserted BETWEEN lines. A private marking guideline may help check an omission but cannot create a requirement or force its preferred method. Empty array if no supported step was skipped. Do NOT name the marking guideline or mark allocation.",
        items: {
          type: 'object',
          properties: {
            after_line_index: {
              type: 'integer',
              minimum: -1,
              description: '0-based line index after which this missing step should have appeared. Use -1 if the step is missing at the very start (before line 0).',
            },
            comment: {
              type: 'string',
              description: 'One sentence describing the missing step. Do NOT cite the marking guideline by name. Do NOT mention marks lost. Do NOT give the answer.',
            },
          },
          required: ['after_line_index', 'comment'],
        },
      },
      teacher_trace: {
        ...TEACHER_TRACE_SCHEMA,
        description:
          'Private audit metadata. Record how supplied G# guidance and O# outcomes affected diagnosis. Never copy private guidance text here.',
      },
    },
    required: ['line_annotations', 'step_gaps', 'teacher_trace'],
  },
};

// Phase 2 verifier: a deterministic equivalence check the diagnostic can call
// mid-reasoning. The model supplies the two expressions (it knows intent — is
// this a simplification? an expansion?); lib/maths-verify.ts gives the answer.
export const MATHS_CHECK_EQUIVALENCE_TOOL: Tool = {
  name: 'check_equivalence',
  description:
    "Deterministically check whether two mathematical expressions are EQUAL. Use this to verify a simplification, expansion, factorisation, or arithmetic step BEFORE you judge a line — e.g. confirm whether the student's line really equals what the previous line should become. Pass each side as a single LaTeX expression (no equals sign). Returns 'equivalent', 'not_equivalent', or 'unknown'. Trust 'equivalent'/'not_equivalent' over your own mental arithmetic. On 'unknown' (the checker only handles polynomial/rational expressions — not trig, surds, logs, or calculus results), use your own judgement.",
  input_schema: {
    type: 'object',
    properties: {
      expr_a: { type: 'string', description: 'First expression as LaTeX — a single expression, NO equals sign.' },
      expr_b: { type: 'string', description: 'Second expression as LaTeX — a single expression, NO equals sign.' },
    },
    required: ['expr_a', 'expr_b'],
  },
};

export const MATHS_STRUCTURE_WORKING_TOOL: Tool = {
  name: 'structure_maths_working',
  description: "Convert free-form maths work into canonical { math, reasoning } lines. Preserve both symbolic working and the student's written justification. Do not correct or improve it.",
  input_schema: {
    type: 'object',
    properties: {
      lines: {
        type: 'array',
        description: "Ordered list of working steps. Each entry is one logical line. Do not skip steps; do not merge unrelated steps.",
        items: {
          type: 'object',
          properties: {
            math: {
              type: 'string',
              description: 'The mathematical content of this line as LaTeX. Empty string if the step contains reasoning only.',
            },
            reasoning: {
              type: 'string',
              description: 'The student\'s own prose explanation/justification for this step, transcribed faithfully. Empty string when none was supplied.',
            },
          },
          required: ['math', 'reasoning'],
        },
      },
    },
    required: ['lines'],
  },
};

// Teacher authoring (#3b): transcribe a photo of a question / worked solution
// into editable task content. TEXT_TOOL for a single question or worked
// solution; PARTS_TOOL for a multi-part question (stem + ordered parts).
export const MATHS_AUTHORING_TEXT_TOOL: Tool = {
  name: 'transcribe_maths_text',
  description: "Transcribe a photo of a maths question OR a worked solution into clean text. Keep all mathematics as inline LaTeX delimited by $...$. Faithful transcription of what is written — do NOT solve the question, add steps, or invent content.",
  input_schema: {
    type: 'object',
    properties: {
      text: {
        type: 'string',
        description: 'The transcribed content as plain text with inline $...$ LaTeX for any mathematics. Preserve the wording and any part labels like (a), (b). Empty string if nothing is legible.',
      },
    },
    required: ['text'],
  },
};

export const MATHS_AUTHORING_PARTS_TOOL: Tool = {
  name: 'transcribe_maths_parts',
  description: "Transcribe a photo of a MULTI-PART maths question into a shared stem plus an ordered list of parts. Keep mathematics as inline LaTeX ($...$). Faithful transcription — do NOT solve, and do NOT invent parts that aren't on the page.",
  input_schema: {
    type: 'object',
    properties: {
      stem: {
        type: 'string',
        description: 'The shared introduction/context that appears BEFORE the parts (e.g. "The function f(x)=…"). Empty string if the question goes straight into (a).',
      },
      parts: {
        type: 'array',
        description: 'The parts, in order.',
        items: {
          type: 'object',
          properties: {
            label: { type: 'string', description: 'The part label as written, e.g. "(a)", "(b)(i)". Empty if unlabelled.' },
            text: { type: 'string', description: 'The text of this part, with inline $...$ LaTeX for any mathematics.' },
          },
          required: ['text'],
        },
      },
    },
    required: ['parts'],
  },
};

export const MATHS_HOLISTIC_TOOL: Tool = {
  name: 'provide_maths_holistic_feedback',
  description: 'Return a compact action plan derived from the validated per-line maths diagnostic.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      revision_progress: {
        type: 'object',
        additionalProperties: false,
        properties: {
          is_revision: { type: 'boolean' },
          resolved: {
            type: 'array',
            minItems: 0,
            maxItems: 2,
            items: { type: 'string', minLength: 1, maxLength: 350 },
          },
          still_working: {
            type: 'array',
            minItems: 0,
            maxItems: 2,
            items: { type: 'string', minLength: 1, maxLength: 350 },
          },
        },
        required: ['is_revision', 'resolved', 'still_working'],
      },
      what_youve_done_well: {
        type: 'array',
        minItems: 0,
        maxItems: 2,
        description: 'Zero to two genuine strengths anchored to named lines. Never pad.',
        items: { type: 'string', minLength: 1, maxLength: 350 },
      },
      top_priority: {
        type: 'string',
        minLength: 1,
        maxLength: 800,
        description: 'Root-cause line/gap, named rule, why it fails or matters, and a safe self-check. Never give a corrected line, new expression, value or answer.',
      },
      improvements: {
        type: 'array',
        minItems: 0,
        maxItems: 2,
        description: 'Zero to two additional, non-overlapping issues. Never repeat the priority or its downstream consequences.',
        items: { type: 'string', minLength: 1, maxLength: 450 },
      },
      self_check: {
        type: 'string',
        minLength: 1,
        maxLength: 400,
        description: 'One question/check the student can apply to their own working without receiving new mathematical content.',
      },
      // Captured for the ProofReady skill database — pulled out server-side and
      // never shown to the student. Listed last so a truncation drops it first.
      skill_assessment: buildSkillAssessmentSchema('maths'),
    },
    required: ['revision_progress', 'what_youve_done_well', 'top_priority', 'improvements', 'self_check', 'skill_assessment'],
  },
};

export const RUBRIC_PARSE_TOOL: Tool = {
  name: 'parse_rubric',
  description:
    "Parse a teacher's marking rubric into structured form. Output the renderer-compatible shape used by the ProofReady UI. Choose 'band' format when the rubric organises descriptors by overall quality level / mark range (Band 5, Grade A, 17-20, etc.). Choose 'criterion' format when the rubric lists separable assessment dimensions (Knowledge, Analysis, Communication, etc.). PRESERVE the teacher's wording verbatim — do not paraphrase, summarise, or merge. Drop pure table-header rows (Marks | Criteria, Range | Descriptor, Marking Criteria) — those are formatting noise, not content. For band format, list highest range first.",
  input_schema: {
    type: 'object',
    properties: {
      format: {
        type: 'string',
        enum: ['band', 'criterion'],
        description: "'band' = quality levels of overall response (highest first); 'criterion' = separable assessment dimensions",
      },
      bands: {
        type: 'array',
        minItems: 1,
        maxItems: 12,
        description: "Populated only when format='band'. One entry per band, highest range first.",
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            range: { type: 'string', minLength: 1, maxLength: 40, description: 'Mark range as written, e.g. "17–20" or "21-25 marks". Marks only: do not include a band letter or performance label.' },
            letter: {
              type: 'string',
              maxLength: 20,
              description: 'Optional author-supplied band/grade letter exactly as written (for example "A"). Empty if none.',
            },
            label: {
              type: 'string',
              maxLength: 100,
              description: 'Optional author-supplied performance-level label exactly as written (for example "Highly Developed"). Empty if none.',
            },
            criteria: {
              type: 'array',
              maxItems: 12,
              items: { type: 'string', minLength: 1, maxLength: 1500 },
              description: 'Descriptor points for this band — ONE point per array entry. If the band descriptor contains multiple distinct sentences/clauses (e.g. one about analysis, one about evidence, one about communication), split them into separate entries. The renderer shows each entry as its own bullet, so multiple distinct points must be separate entries even if the teacher wrote them as a continuous paragraph. Only return a single entry if the descriptor is genuinely one indivisible point. Preserve the teacher\'s wording verbatim.',
            },
          },
          required: ['range', 'criteria'],
        },
      },
      criteria: {
        type: 'array',
        minItems: 1,
        maxItems: 12,
        description: "Populated only when format='criterion'. Preserve the teacher's order.",
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: {
              type: 'string',
              maxLength: 30,
              description: 'An explicit criterion ID exactly as written (for example "C1"). Empty if the source has no ID; never invent one.',
            },
            name: { type: 'string', minLength: 1, maxLength: 300, description: 'Criterion name exactly as written (e.g. "Knowledge and understanding")' },
            range: { type: 'string', maxLength: 40, description: 'Marks allocation, e.g. "3" or "3-5". Empty string if not specified.' },
            details: {
              type: 'array',
              maxItems: 12,
              items: { type: 'string', minLength: 1, maxLength: 1500 },
              description: 'Bullet points or detail sentences for this criterion (empty array if none).',
            },
          },
          required: ['name', 'range', 'details'],
        },
      },
    },
    required: ['format'],
  },
};

export const CLASS_FEEDBACK_TOOL: Tool = {
  name: 'provide_class_feedback',
  description: 'Return aggregated class-level feedback synthesised from individual student feedbacks.',
  input_schema: {
    type: 'object',
    properties: {
      class_strengths: { type: 'array', items: { type: 'string' } },
      class_weaknesses: { type: 'array', items: { type: 'string' } },
      task_verb_adherence: { type: 'string' },
      top_priorities: { type: 'array', items: { type: 'string' } },
      overall_snapshot: { type: 'string' },
    },
    required: ['class_strengths', 'class_weaknesses', 'task_verb_adherence', 'top_priorities', 'overall_snapshot'],
  },
};

export const BOTTOM_DECILE_TOOL: Tool = {
  name: 'provide_bottom_decile_patterns',
  description:
    'Identify the dominant patterns of mistakes appearing in the AI improvement feedback for the lowest-scoring group of students. Output UP TO 3 actionable, specific patterns a head of teaching & learning could action — only as many as the sample genuinely supports; do not pad to three.',
  input_schema: {
    type: 'object',
    properties: {
      patterns: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        description: '1–3 dominant patterns, most widespread first. Return FEWER than 3 if the sample only supports fewer — do not invent a pattern to reach three.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string', description: 'One short, specific sentence naming the mistake (e.g. "Treating analyse as describe — listing features without explaining significance").' },
            detail: { type: 'string', description: '1-2 sentences expanding what the pattern looks like and why it matters for these students.' },
            prevalence_note: {
              type: 'string',
              enum: ['in most of the reviewed sample', 'in several of the reviewed sample', 'in a few of the reviewed sample'],
              description: 'How widespread within THE REVIEWED SAMPLE (not the whole cohort — you only saw a slice). Pick the closest bracket; never state a number or a cohort-wide fraction.',
            },
          },
          required: ['rank', 'headline', 'detail', 'prevalence_note'],
        },
      },
    },
    required: ['patterns'],
  },
};

export const TOP_DECILE_TOOL: Tool = {
  name: 'provide_top_decile_next_steps',
  description:
    'For the highest-scoring group of students, identify UP TO 3 useful next-step recommendations to lift their work further. Stretch-focused — these students already perform well. Only as many as the sample supports; do not pad to three.',
  input_schema: {
    type: 'object',
    properties: {
      next_steps: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        description: '1–3 next steps, most impactful first. Return fewer than 3 if the sample only supports fewer.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string', description: 'One sentence naming the stretch step (e.g. "Sustain critical evaluation across all body paragraphs, not just paragraph 2").' },
            detail: { type: 'string', description: '1-2 sentences explaining what the upgrade looks like in their writing.' },
          },
          required: ['rank', 'headline', 'detail'],
        },
      },
    },
    required: ['next_steps'],
  },
};

export const VERB_DEPTH_TOOL: Tool = {
  name: 'provide_verb_depth_patterns',
  description:
    'Examine how students across the school are handling NESA directive verbs. For each verb that appears with enough signal, surface the pattern in how it is being executed. This is the single most actionable diagnostic for HSC writing — it tells leadership which verbs need whole-faculty PD.',
  input_schema: {
    type: 'object',
    properties: {
      verbs: {
        type: 'array',
        description: 'Up to 6 verbs with the strongest cross-school pattern. Skip verbs with insufficient signal.',
        items: {
          type: 'object',
          properties: {
            verb: { type: 'string', description: 'The NESA directive verb (e.g. "analyse", "evaluate", "justify").' },
            handling_note: { type: 'string', description: 'One sentence describing how students are handling this verb (e.g. "Treated as describe — students list features without explaining significance" or "Well executed — most students sustain critical judgement with evidence").' },
            faculties_involved: { type: 'array', items: { type: 'string' }, description: 'Faculties (KLAs) where this pattern is visible.' },
            severity: { type: 'string', enum: ['strength', 'mixed', 'concern'], description: "'strength' if the verb is being handled well, 'concern' if students consistently fall short, 'mixed' if patterns vary." },
          },
          required: ['verb', 'handling_note', 'faculties_involved', 'severity'],
        },
      },
      overall_pattern: { type: 'string', description: '1-2 sentences summarising the dominant cross-verb pattern leadership should action.' },
    },
    required: ['verbs', 'overall_pattern'],
  },
};

export const COMMON_GAPS_TOOL: Tool = {
  name: 'provide_common_gaps',
  description: 'Top 3 gaps appearing in improvement feedback across the whole cohort (not just the bottom decile). These drive whole-staff PD priorities.',
  input_schema: {
    type: 'object',
    properties: {
      gaps: {
        type: 'array',
        maxItems: 3,
        description: 'Exactly 3 cohort-wide gaps, ranked by prevalence.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string' },
            detail: { type: 'string' },
            faculties_involved: { type: 'array', items: { type: 'string' } },
          },
          required: ['rank', 'headline', 'detail', 'faculties_involved'],
        },
      },
    },
    required: ['gaps'],
  },
};

// Generates the cohort gaps AND strengths together in one call so the two cards
// can never contradict each other (e.g. "uses concrete evidence" as a strength
// while "claims lack evidence" appears as a gap). The handler fans the result
// out into the common_gaps + things_done_well caches.
export const COHORT_PATTERNS_TOOL: Tool = {
  name: 'provide_cohort_patterns',
  description: 'The top 3 gaps AND top 3 strengths across the whole cohort, produced together and kept internally consistent — a skill is never listed as both a strength and a gap.',
  input_schema: {
    type: 'object',
    properties: {
      gaps: {
        type: 'array',
        maxItems: 3,
        description: 'Exactly 3 cohort-wide gaps, ranked by prevalence.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string' },
            detail: { type: 'string' },
            faculties_involved: { type: 'array', items: { type: 'string' } },
          },
          required: ['rank', 'headline', 'detail', 'faculties_involved'],
        },
      },
      strengths: {
        type: 'array',
        maxItems: 3,
        description: 'Exactly 3 cohort-wide strengths students show consistently. Must NOT contradict the gaps — do not praise a skill whose absence is listed as a gap.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string' },
            detail: { type: 'string' },
            faculties_involved: { type: 'array', items: { type: 'string' } },
          },
          required: ['rank', 'headline', 'detail', 'faculties_involved'],
        },
      },
    },
    required: ['gaps', 'strengths'],
  },
};

// Lesson Builder — a differentiated SUPPORT layer for one student on a shared
// task. The question, criteria and outcomes stay identical for everyone; only
// scaffolding / extension / focus differ. No teacher-facing or dimension fields:
// the model reasons about the skill profile internally and emits student-facing
// support only.
export const DIFFERENTIATED_ACTIVITY_TOOL: Tool = {
  name: 'provide_differentiated_activity',
  description: 'A differentiated support layer for one student on a shared task. The question, criteria and outcomes are fixed — only scaffolding, an optional extension, and a short student-facing focus differ.',
  input_schema: {
    type: 'object',
    properties: {
      student_focus: {
        type: 'string',
        description: 'One or two sentences addressed directly TO the student: what to focus on this time. Encouraging, forward-looking, framed as an invitation or goal — NEVER a diagnosis. Do not mention skill levels, bands, weaknesses, or "because you…". If the student is strong across the board, make this about the extension.',
      },
      scaffolding: {
        type: 'array',
        items: { type: 'string' },
        description: 'Concrete, specific supports for the 1–2 developing skills being targeted (e.g. a structure to follow, sentence stems, a "claim → evidence → explanation" reminder, where a step needs justification). 0–4 short items. Empty array if the student is secure and needs none.',
      },
      extension: {
        type: 'string',
        description: 'An optional stretch that deepens THIS SAME task for a secure/extending student (e.g. "also weigh this against one alternative approach"). Empty string if not applicable. Never a different task.',
      },
    },
    required: ['student_focus', 'scaffolding', 'extension'],
  },
};

// Lesson Builder (maths) — a re-skinned version of the question calibrated to one
// student. SAME outcome + SAME solution method; only the difficulty of the
// instance changes (numbers/coefficients/context, with the step structure held
// fixed). This is the maths-specific divergence from writing's support-only model.
export const DIFFERENTIATED_MATHS_ACTIVITY_TOOL: Tool = {
  name: 'provide_differentiated_maths_activity',
  description: 'A re-skinned version of a maths question calibrated to one student: SAME outcome and SAME solution method, only the difficulty of the instance changes. Plus a short focus and optional scaffolding.',
  input_schema: {
    type: 'object',
    properties: {
      question: {
        type: 'string',
        description: 'The re-skinned question for this student. It MUST be solvable with the IDENTICAL method as the original and assess the SAME outcome — only the difficulty of the instance differs. Keep the original wording and structure; change the numbers/coefficients/context only, keeping the same number of steps. Never change the topic or technique. Must be unambiguous and fully solvable.',
      },
      difficulty: {
        type: 'string',
        enum: ['easier', 'same', 'harder'],
        description: 'Difficulty of this version relative to the original.',
      },
      student_focus: {
        type: 'string',
        description: 'One short sentence to the student about what to focus on — an invitation, never a diagnosis. No levels or bands.',
      },
      scaffolding: {
        type: 'array',
        items: { type: 'string' },
        description: '0–3 short, concrete supports (e.g. a first-step reminder, where to show justification). Empty array if not needed.',
      },
    },
    required: ['question', 'difficulty', 'student_focus', 'scaffolding'],
  },
};

// Lesson Builder (maths) — the independent VERIFIER for a re-skinned question.
// A fresh model works the re-skinned question from scratch and reports whether
// it is solvable, method-matched to the original, and at an appropriate
// difficulty. The overall pass/fail is derived server-side from the three
// booleans (we never trust a single self-graded "ok"). Nothing here is shown to
// the student.
export const MATHS_RESKIN_VERIFY_TOOL: Tool = {
  name: 'verify_reskinned_question',
  description: 'The result of independently working and vetting a re-skinned maths question before it is shown to a student: a full worked solution plus three independent judgements (solvable, method-matched, difficulty-appropriate) and a short reason.',
  input_schema: {
    type: 'object',
    properties: {
      worked_solution: {
        type: 'string',
        description: 'Your full step-by-step solution to the RE-SKINNED question, derived from scratch, ending in a final answer. This is the proof you actually solved it.',
      },
      solvable: {
        type: 'boolean',
        description: 'True only if the re-skinned question is well-posed, unambiguous, has no missing information or internal contradiction, and lands on a definite answer. A messy/ugly answer is fine; an impossible or under-specified one is not. If uncertain, false.',
      },
      method_matches: {
        type: 'boolean',
        description: 'True only if the re-skinned question assesses the SAME outcome and requires the SAME solution method/technique as the original. Topic drift or a different technique → false. If uncertain, false.',
      },
      difficulty_appropriate: {
        type: 'boolean',
        description: 'True only if it is a genuine re-skin at a sensible difficulty — the same kind of task taking a comparable number of steps — not materially harder, trivially easier, or restructured. If uncertain, false.',
      },
      reason: {
        type: 'string',
        description: 'One short sentence explaining the verdict — especially what failed when any judgement is false.',
      },
    },
    required: ['worked_solution', 'solvable', 'method_matches', 'difficulty_appropriate', 'reason'],
  },
};

export const THINGS_DONE_WELL_TOOL: Tool = {
  name: 'provide_things_done_well',
  description: 'Top 3 things students across the school are consistently doing well, drawn from AI strength feedback. Useful for sharing best practice between faculties and for celebrating wins in faculty meetings.',
  input_schema: {
    type: 'object',
    properties: {
      strengths: {
        type: 'array',
        description: 'Exactly 3 strengths, most prevalent first.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string' },
            detail: { type: 'string' },
            faculties_involved: { type: 'array', items: { type: 'string' } },
          },
          required: ['rank', 'headline', 'detail', 'faculties_involved'],
        },
      },
    },
    required: ['strengths'],
  },
};

export const SCHOOL_INSIGHTS_TOOL: Tool = {
  name: 'provide_school_insights',
  description:
    'Return a cross-faculty synthesis of student writing performance for an entire school, rolled up from per-task class-level feedback. Written for school leadership (Head of Teaching & Learning, Deputy Principal). Aggregates strengths, gaps, and cross-faculty patterns into a leadership-actionable overview.',
  input_schema: {
    type: 'object',
    properties: {
      school_snapshot: {
        type: 'string',
        description:
          '2 to 3 sentences giving an honest overall picture of student writing performance across the school. Where is the cohort strongest? Where are the most consistent gaps? Frame for leadership (not parents, not students).',
      },
      school_strengths: {
        type: 'array',
        maxItems: 3,
        items: { type: 'string' },
        description:
          'Up to 3 strengths that appear across multiple tasks / faculties. Each entry one specific point — name the skill, concept, or approach. Avoid generic praise.',
      },
      school_weaknesses: {
        type: 'array',
        maxItems: 3,
        items: { type: 'string' },
        description:
          'Up to 3 gaps or misconceptions that appear across multiple tasks / faculties. Be specific about what is going wrong and how widespread it is.',
      },
      verb_depth_patterns: {
        type: 'string',
        description:
          'A short paragraph on how students are handling NESA task verbs across the school. Common patterns (e.g. "analyse" being treated as "describe"). Reference faculties where this is most visible.',
      },
      by_faculty: {
        type: 'array',
        description:
          'Per-faculty breakdown. Include only faculties that have at least one task with class-level feedback. Faculty = the NSW KLA grouping (HSIE, English, PDHPE, etc.) inferred from the task course.',
        items: {
          type: 'object',
          properties: {
            faculty: { type: 'string', description: 'Faculty / KLA name (e.g. PDHPE, English, HSIE).' },
            task_count: { type: 'integer', description: 'Number of tasks contributing to this faculty rollup.' },
            strengths: {
              type: 'array',
              items: { type: 'string' },
              description: 'Up to 3 faculty-level strengths.',
            },
            weaknesses: {
              type: 'array',
              items: { type: 'string' },
              description: 'Up to 3 faculty-level gaps.',
            },
            notable_pattern: {
              type: 'string',
              description: 'One sentence on the standout pattern for this faculty.',
            },
          },
          required: ['faculty', 'task_count', 'strengths', 'weaknesses', 'notable_pattern'],
        },
      },
    },
    required: [
      'school_snapshot',
      'school_strengths',
      'school_weaknesses',
      'verb_depth_patterns',
      'by_faculty',
    ],
  },
};

// ─────────────── Single-student LLM card tools ───────────────

export const STUDENT_TOP_MISTAKES_TOOL: Tool = {
  name: 'provide_student_top_mistakes',
  description:
    'Identify the 3 most recurring mistakes appearing across one student\'s AI improvement feedback. The audience is the student\'s teacher — be specific, name the student, and tie each mistake to something teachable.',
  input_schema: {
    type: 'object',
    properties: {
      mistakes: {
        type: 'array',
        description: 'Exactly 3 mistakes, ranked by how often they appear across this student\'s submissions.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string', description: 'One short sentence naming the recurring mistake.' },
            detail: { type: 'string', description: '1-2 sentences expanding what the pattern looks like in this student\'s writing and what specifically would address it.' },
          },
          required: ['rank', 'headline', 'detail'],
        },
      },
    },
    required: ['mistakes'],
  },
};

export const STUDENT_STRETCH_GOALS_TOOL: Tool = {
  name: 'provide_student_stretch_goals',
  description:
    'For one student, identify the 3 highest-impact next-step recommendations to lift their work. Personalised to their writing patterns, not generic advice.',
  input_schema: {
    type: 'object',
    properties: {
      next_steps: {
        type: 'array',
        description: 'Exactly 3 next steps, ordered by impact.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string', description: 'One sentence naming the stretch step for this student.' },
            detail: { type: 'string', description: '1-2 sentences explaining what the upgrade looks like for this student specifically.' },
          },
          required: ['rank', 'headline', 'detail'],
        },
      },
    },
    required: ['next_steps'],
  },
};

export const STUDENT_STRENGTHS_TOOL: Tool = {
  name: 'provide_student_strengths',
  description: 'Top 3 strengths this student is demonstrating consistently across their AI feedback. Drawn from the strengths and what_youve_done_well sections.',
  input_schema: {
    type: 'object',
    properties: {
      strengths: {
        type: 'array',
        description: 'Exactly 3 strengths, ranked by how consistent they are across this student\'s submissions.',
        items: {
          type: 'object',
          properties: {
            rank: { type: 'integer', minimum: 1, maximum: 3 },
            headline: { type: 'string' },
            detail: { type: 'string' },
          },
          required: ['rank', 'headline', 'detail'],
        },
      },
    },
    required: ['strengths'],
  },
};

export const STUDENT_SUMMARY_TOOL: Tool = {
  name: 'provide_student_summary',
  description:
    'Write a 4–6 sentence report-style narrative paragraph for one student that a classroom teacher could use as the starting point for a parent meeting, report comment, or feedback chat. Address the student in third person, name them, and ground every claim in their actual feedback corpus.',
  input_schema: {
    type: 'object',
    properties: {
      summary_paragraph: {
        type: 'string',
        description: '4–6 sentences. Open with where the student sits overall, then their key strength(s), then their key priority(ies), and close with a concrete next step. Address the student by name in third person. Do NOT predict marks or bands.',
      },
      headline_strength: { type: 'string', description: 'One short sentence — the single thing this student is doing best.' },
      headline_priority: { type: 'string', description: 'One short sentence — the single most impactful thing to address next.' },
      tone_note: { type: 'string', description: 'One sentence describing the overall tone of their writing development (e.g. "Showing steady gains across drafts", "Plateauing — same priorities recurring across tasks", "Improving in structure but content depth still uneven").' },
    },
    required: ['summary_paragraph', 'headline_strength', 'headline_priority', 'tone_note'],
  },
};

/**
 * Lightweight schema used by the silent insights pass on marked_task /
 * quick_task submissions. Output is never shown to students — it feeds the
 * cohort LLM cards and the student profile only. Same shape as the relevant
 * subset of HOLISTIC_FEEDBACK_TOOL so the existing consumers
 * (insights-card-generate, lib/student-profile) work without changes.
 */
export function buildInsightsSignalsTool(family: SkillFamily): Tool {
  return {
  name: 'provide_insights_signals',
  description:
    'Extract structured signals from a student submission for school-level analytics. Never shown to the student — these feed cohort LLM cards and the student profile only.',
  input_schema: {
    type: 'object',
    properties: {
      what_youve_done_well: {
        type: 'object',
        properties: {
          summary: {
            type: 'array',
            items: { type: 'string' },
            description: '2–3 short strength tags, 5–10 words each. Aggregate-friendly phrasing.',
          },
        },
        required: ['summary'],
      },
      task_verb_check: {
        type: 'object',
        properties: {
          summary: {
            type: 'string',
            description: 'One sentence on whether the draft operates at the depth the directive verb requires.',
          },
        },
        required: ['summary'],
      },
      improvements: {
        type: 'object',
        properties: {
          summary: {
            type: 'array',
            items: { type: 'string' },
            description: '2–4 short improvement tags, 5–10 words each. Aggregate-friendly phrasing.',
          },
          detail: {
            type: 'array',
            items: { type: 'string' },
            description: 'One short sentence per tag explaining what the student needs to do differently.',
          },
        },
        required: ['summary', 'detail'],
      },
      top_priority: {
        type: 'string',
        description: 'One sentence — the single most useful next step.',
      },
      // Feeds the ProofReady skill database — quick/marked tasks are the bulk of
      // submissions, so this is where most signal accrues. Never shown to students.
      // Family-aware: writing (W1–W7) for essays, maths (M1–M6) for maths working.
      skill_assessment: buildSkillAssessmentSchema(family),
    },
    required: ['what_youve_done_well', 'task_verb_check', 'improvements', 'top_priority', 'skill_assessment'],
  },
  };
}

// Back-compat default (writing). Prefer buildInsightsSignalsTool(family).
export const INSIGHTS_SIGNALS_TOOL: Tool = buildInsightsSignalsTool('writing');

/**
 * Lightweight, STUDENT-FACING tool for the short-answer pass of a multi-question
 * take-home assessment (lib/multi-question-feedback.ts). Deliberately omits the
 * 7-dimension `skill_assessment` that buildInsightsSignalsTool carries: on Haiku
 * that heavy field made the model intermittently drop the simple required
 * student fields (improvements / top_priority), failing the call. With only the
 * four small fields the model fills it reliably. Short-answer questions don't
 * feed the skill database (their signal is thin anyway); the extended-response
 * questions carry the skill read for the submission.
 */
export const SHORT_ANSWER_FEEDBACK_TOOL: Tool = {
  name: 'provide_short_answer_feedback',
  description: 'Return brief evidence-grounded feedback on ONE short-answer question.',
  input_schema: {
    type: 'object',
    additionalProperties: false,
    properties: {
      feedback_version: { type: 'integer', enum: [2] },
      revision_progress: {
        type: 'object',
        additionalProperties: false,
        properties: {
          is_revision: { type: 'boolean' },
          resolved: {
            type: 'array',
            minItems: 0,
            maxItems: 3,
            items: { type: 'string', minLength: 1, maxLength: 280 },
          },
          still_working: {
            type: 'array',
            minItems: 0,
            maxItems: 3,
            items: { type: 'string', minLength: 1, maxLength: 280 },
          },
        },
        required: ['is_revision', 'resolved', 'still_working'],
      },
      anchored_strengths: {
        type: 'array',
        minItems: 0,
        maxItems: 2,
        description: 'Zero to two genuine strengths; never pad.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            evidence_quote: {
              type: 'string',
              minLength: 1,
              maxLength: 300,
              description: 'Exact quote copied character-for-character from the answer.',
            },
            why_it_works: { type: 'string', minLength: 1, maxLength: 350 },
            keep_doing: { type: 'string', minLength: 1, maxLength: 180 },
          },
          required: ['evidence_quote', 'why_it_works', 'keep_doing'],
        },
      },
      task_alignment: {
        type: 'object',
        additionalProperties: false,
        properties: {
          status: {
            type: 'string',
            enum: ['met', 'partly_met', 'not_yet', 'not_assessable'],
          },
          summary: {
            type: 'string',
            minLength: 1,
            maxLength: 350,
            description: 'Whether the answer performs every explicit part and command word, in plain student language.',
          },
          evidence_quote: {
            type: 'string',
            maxLength: 300,
            description: 'Optional exact quote copied from the answer.',
          },
        },
        required: ['status', 'summary'],
      },
      revision_actions: {
        type: 'array',
        minItems: 1,
        maxItems: 3,
        description: 'The highest-value changes in priority order; use fewer for lower-mark questions.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            id: { type: 'string', pattern: '^A[1-3]$' },
            priority: { type: 'integer', minimum: 1, maximum: 3 },
            summary: { type: 'string', minLength: 1, maxLength: 180 },
            anchor: {
              type: 'object',
              additionalProperties: false,
              properties: {
                kind: {
                  type: 'string',
                  enum: ['quote', 'missing_requirement', 'whole_response'],
                },
                text: { type: 'string', minLength: 1, maxLength: 350 },
                occurrence: { type: 'integer', minimum: 1 },
              },
              required: ['kind', 'text'],
            },
            diagnosis: { type: 'string', minLength: 1, maxLength: 450 },
            why_it_matters: { type: 'string', minLength: 1, maxLength: 350 },
            steps: {
              type: 'array',
              minItems: 1,
              maxItems: 2,
              items: { type: 'string', minLength: 1, maxLength: 250 },
            },
            self_check: { type: 'string', minLength: 1, maxLength: 250 },
            criterion_reference: { type: 'string', maxLength: 250 },
          },
          required: ['id', 'priority', 'summary', 'anchor', 'diagnosis', 'why_it_matters', 'steps', 'self_check'],
        },
      },
      criteria_alignment: {
        type: 'array',
        minItems: 0,
        maxItems: 12,
        description: 'One concise status for each supplied C# or D# criterion. Empty only when no criteria were supplied.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            criterion_id: {
              type: 'string',
              pattern: '^[CD][0-9]{1,2}$',
              description: 'Copy the stable identifier supplied with this criterion.',
            },
            requirement: {
              type: 'string',
              minLength: 1,
              maxLength: 300,
              description: 'A brief plain-language restatement of this supplied criterion.',
            },
            status: {
              type: 'string',
              enum: ['met', 'partly_met', 'not_yet', 'not_assessable'],
            },
            evidence_quote: {
              type: 'string',
              maxLength: 300,
              description: 'Optional exact quote copied from the answer.',
            },
            feedback: {
              type: 'string',
              minLength: 1,
              maxLength: 400,
              description: 'One evidence-grounded reason and, if needed, a concise next move.',
            },
          },
          required: ['criterion_id', 'requirement', 'status', 'feedback'],
        },
      },
      submission_check: {
        type: 'string',
        minLength: 1,
        maxLength: 280,
        description: 'One final self-check for this exact question.',
      },
      teacher_trace: {
        ...TEACHER_TRACE_SCHEMA,
        description:
          'Private audit metadata. Record how supplied G# guidance and O# outcomes affected the diagnosis. Never copy private guidance text here.',
      },
    },
    required: ['feedback_version', 'revision_progress', 'anchored_strengths', 'task_alignment', 'revision_actions', 'criteria_alignment', 'submission_check', 'teacher_trace'],
  },
};

export const CLASS_PROFILE_SUMMARY_TOOL: Tool = {
  name: 'synthesise_class_profile_summary',
  description:
    'Aggregate the longitudinal profiles of a class\'s currently-enrolled students into a coherent picture of where the cohort stands as it enters this class. Use this when a teacher wants to know what the class looks like coming in, before they\'ve set tasks of their own.',
  input_schema: {
    type: 'object',
    properties: {
      aggregate_narrative: {
        type: 'string',
        description: '3–5 sentences describing the cohort\'s baseline as they enter this class. What is consistently strong, what is consistently a priority, what variation exists. Aggregate only — never name individual students.',
      },
      top_strengths: {
        type: 'array',
        items: { type: 'string' },
        description: 'Top 3 strengths that recur across multiple students\' profiles. Each 5–12 words.',
      },
      top_priorities: {
        type: 'array',
        items: { type: 'string' },
        description: 'Top 3 priorities that recur across multiple students\' profiles. Each 5–12 words. These should be patterns the teacher can target in their first few weeks of lessons.',
      },
    },
    required: ['aggregate_narrative', 'top_strengths', 'top_priorities'],
  },
};
