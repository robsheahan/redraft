/**
 * Server-side validation for the student-facing output of maths Pass B.
 *
 * Tool schemas guide the model, but they are not a trust boundary: a truncated
 * or malformed tool call can still carry missing/duplicate indices, invalid
 * statuses, or comments that break ProofReady's feedback guardrails. Keep this
 * validator deliberately bounded and deterministic. It checks structure plus
 * only obvious prohibited phrasing; nuanced mathematical quality remains the
 * model/evaluation suite's job.
 */

export const MATHS_DIAGNOSTIC_STATUSES = [
  'ok',
  'ok_following_through',
  'slip',
  'error',
] as const;

export const MATHS_DIAGNOSTIC_CATEGORIES = [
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
] as const;

export type MathsDiagnosticStatus = typeof MATHS_DIAGNOSTIC_STATUSES[number];
export type MathsDiagnosticCategory = typeof MATHS_DIAGNOSTIC_CATEGORIES[number];

export interface ValidatedMathsLineAnnotation {
  line_index: number;
  math_status: MathsDiagnosticStatus;
  category: MathsDiagnosticCategory;
  comment: string;
}

export interface ValidatedMathsStepGap {
  after_line_index: number;
  comment: string;
}

export interface ValidatedMathsDiagnostic {
  line_annotations: ValidatedMathsLineAnnotation[];
  step_gaps: ValidatedMathsStepGap[];
}

export type MathsDiagnosticValidationResult =
  | { ok: true; value: ValidatedMathsDiagnostic }
  | { ok: false; errors: string[] };

const STATUS_SET = new Set<string>(MATHS_DIAGNOSTIC_STATUSES);
const CATEGORY_SET = new Set<string>(MATHS_DIAGNOSTIC_CATEGORIES);
const MAX_COMMENT_CHARS = 1000;
const MAX_ERRORS = 12;
const SMALL_WORD_NUMBER =
  '(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen)';
const TENS_WORD_NUMBER =
  '(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)(?:[-\\s](?:one|two|three|four|five|six|seven|eight|nine))?)';
const UNDER_THOUSAND_WORD_NUMBER =
  `(?:${SMALL_WORD_NUMBER}|${TENS_WORD_NUMBER}|` +
  `(?:one|two|three|four|five|six|seven|eight|nine)\\s+hundred` +
  `(?:\\s+(?:and\\s+)?(?:${SMALL_WORD_NUMBER}|${TENS_WORD_NUMBER}))?)`;
const COMPOUND_WORD_NUMBER =
  `(?:${UNDER_THOUSAND_WORD_NUMBER}|${UNDER_THOUSAND_WORD_NUMBER}\\s+thousand` +
  `(?:\\s+(?:and\\s+)?${UNDER_THOUSAND_WORD_NUMBER})?)`;
const WORD_FRACTION =
  '(?:(?:one|two|three|four|five|six|seven|eight|nine)\\s+' +
  '(?:halves|thirds?|quarters?|fifths?|sixths?|sevenths?|eighths?|ninths?|tenths?)|' +
  '(?:a\\s+)?(?:half|quarter))';
const MIXED_WORD_FRACTION =
  `(?:${COMPOUND_WORD_NUMBER}\\s+and\\s+(?:a\\s+)?(?:half|quarter)|${WORD_FRACTION})`;
const NUMERIC_VALUE =
  '(?:[-−]\\s*)?\\d+(?:\\.\\d+)?(?:[eE][+\\-−]?\\d+)?' +
  '(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?)?';
const LATEX_FRACTION =
  '\\\\(?:d?frac)\\s*\\{\\s*[-−]?\\d+(?:\\.\\d+)?\\s*\\}' +
  '\\s*\\{\\s*\\d+(?:\\.\\d+)?\\s*\\}';
const SIGNED_WORD_VALUE =
  `(?:(?:negative|minus|positive)\\s+)?` +
  `(?:${MIXED_WORD_FRACTION}|${COMPOUND_WORD_NUMBER}|${WORD_FRACTION})`;
const NUMBER_OR_VALUE =
  `(?:(?:(?:approximately|about|roughly|around)\\s+)?` +
  `(?:${NUMERIC_VALUE}|${LATEX_FRACTION}|${SIGNED_WORD_VALUE})|` +
  `pi|infinity|undefined|no\\s+(?:real\\s+)?solutions?|all\\s+real\\s+numbers?)`;
const RADICAL_VALUE =
  `(?:[-−]?\\s*(?:√\\s*(?:\\d+(?:\\.\\d+)?|[a-zA-Z])|` +
  `\\\\sqrt\\s*\\{\\s*(?:[-−]?\\s*\\d+(?:\\.\\d+)?|[a-zA-Z])\\s*\\}))`;
const RAW_REVEALED_VALUE = `(?:${NUMBER_OR_VALUE}|${RADICAL_VALUE})`;
const SAFE_QUANTITY_NOUN_SOURCE =
  `(?:decimal\\s+places?|significant\\s+figures?|lines?|steps?|methods?|formulae?|formulas?|` +
  `equations?|expressions?|terms?|variables?|examples?|checks?|transformations?|conclusions?|` +
  `statements?|intervals?|values?|paragraphs?|sentences?|reasons?|factors?|` +
  `inequalit(?:y|ies)|coordinates?|matrices?|matrix|roots?|solutions?|vectors?|` +
  `rows?|columns?|column\\s+vectors?|branches?|ratios?|asymptotes?|tables?|` +
  `domain\\s+restrictions?|operations?|calculations?|comparisons?|cases?|regions?|sides?|` +
  `signs?|coefficients?|conditions?|restrictions?|brackets?|fractions?|angles?|` +
  `ordered\\s+pairs?|endpoints?|outcomes?|diagrams?|directions?|substitutions?|` +
  `data\\s+points?|points?|assumptions?|polynomials?|categories?|labels?|limitations?|` +
  `entries?|rules?|conjectures?|axes?)`;
const SAFE_QUANTITY_ADJECTIVE_SOURCE =
  `(?:clear|justified|complete|shown|written|well[-\\s]+justified|well[-\\s]+explained|` +
  `distinct|separate|accurate|intermediate|possible|ordered|key|piecewise|recursive)`;
const REVEALED_VALUE =
  `${RAW_REVEALED_VALUE}` +
  // These continuations describe format/quantity, not a mathematical result.
  `(?!\\s+of\\b)` +
  `(?!\\s+(?:(?:${SAFE_QUANTITY_ADJECTIVE_SOURCE})\\s+){0,2}` +
  `${SAFE_QUANTITY_NOUN_SOURCE}\\b)` +
  `(?=$|[\\s.,;:!?)}\\]])`;
const COORDINATE_VALUE =
  `\\(\\s*${RAW_REVEALED_VALUE}\\s*,\\s*${RAW_REVEALED_VALUE}\\s*\\)`;
const ALGEBRAIC_TERM =
  `(?:[-−]?\\s*\\d+(?:\\.\\d+)?[a-zA-Z](?:\\s*\\^\\s*[-−]?\\d+)?|` +
  `[a-zA-Z](?:\\s*\\^\\s*[-−]?\\d+)?|[-−]?\\s*\\d+(?:\\.\\d+)?)`;
const SYMBOLIC_VALUE =
  `(?:[-−]?\\s*(?:\\d+(?:\\.\\d+)?(?:\\s*\\/\\s*\\d+(?:\\.\\d+)?)?\\s*)?` +
  `(?:π|pi|√\\s*(?:\\d+(?:\\.\\d+)?|[a-zA-Z])|` +
  `\\\\sqrt\\s*\\{\\s*(?:[-−]?\\s*\\d+(?:\\.\\d+)?|[a-zA-Z])\\s*\\}|` +
  `\\\\(?:d?frac)\\s*\\{\\s*[-−]?\\d+(?:\\.\\d+)?\\s*\\}` +
  `\\s*\\{\\s*\\d+(?:\\.\\d+)?\\s*\\}))`;
const UNIT_SUFFIX =
  `(?:%|°|degrees?|(?:mm|cm|m|km)(?:²|³|\\^\\s*[23])?)` +
  `(?=$|[\\s.,;:!?)}\\]])`;
const VALUE_WITH_UNIT =
  `(?:${RAW_REVEALED_VALUE}\\s*${UNIT_SUFFIX}|` +
  `${REVEALED_VALUE}|${SYMBOLIC_VALUE}(?:\\s*${UNIT_SUFFIX})?)`;
const ALGEBRAIC_SIDE =
  `(?:(?:[A-Za-z]\\s*\\([^)!?\\n]{1,24}\\))|${ALGEBRAIC_TERM})` +
  `(?:\\s*[+\\-−*/]\\s*${ALGEBRAIC_TERM})*`;
const COMPARISON_EXPRESSION =
  `${ALGEBRAIC_SIDE}\\s*(?:=|≈|<|>|≤|≥|<=|>=)\\s*` +
  `(?:${ALGEBRAIC_SIDE}|${VALUE_WITH_UNIT})`;
const ALGEBRAIC_EXPRESSION =
  `${ALGEBRAIC_TERM}\\s*(?:[+\\-−*/]\\s*${ALGEBRAIC_TERM})+` +
  `(?=$|[\\s.,;:!?)}\\]])`;
const FACTORED_EXPRESSION =
  `(?:\\(\\s*${ALGEBRAIC_SIDE}\\s*\\)\\s*){2,}`;
const SET_OR_INTERVAL_VALUE =
  `(?:\\{|\\[)\\s*[^\\]}\\]\\n]{1,80}\\s*(?:\\}|\\])`;
const PARENTHESISED_RESULT =
  `\\(\\s*(?:${COMPARISON_EXPRESSION}|${ALGEBRAIC_EXPRESSION})\\s*\\)`;
const VALUE_LIST =
  `${VALUE_WITH_UNIT}(?:\\s*(?:,|and|to)\\s*${VALUE_WITH_UNIT})+`;
const REVEALED_RESULT =
  `(?:${PARENTHESISED_RESULT}|${COORDINATE_VALUE}|${SET_OR_INTERVAL_VALUE}|` +
  `${FACTORED_EXPRESSION}|${COMPARISON_EXPRESSION}|${ALGEBRAIC_EXPRESSION}|` +
  `${VALUE_LIST}|${VALUE_WITH_UNIT})`;
const PROSE_NUMBER =
  `(?:\\d+(?:\\.\\d+)?|${MIXED_WORD_FRACTION}|${SIGNED_WORD_VALUE})`;
const SAFE_QUANTITY_NOUN = SAFE_QUANTITY_NOUN_SOURCE;
const SAFE_REFERENCE_NUMBER = new RegExp(
  `\\b(?:lines?|steps?|drafts?|questions?|parts?)\\s*#?\\s*${PROSE_NUMBER}` +
  `(?:\\s*[–—-]\\s*${PROSE_NUMBER})?\\b`,
  'gi',
);
const SAFE_BETWEEN_REFERENCE = new RegExp(
  `\\bbetween\\s+(?:lines?|steps?)\\s+${PROSE_NUMBER}\\s+and\\s+${PROSE_NUMBER}\\b`,
  'gi',
);
const SAFE_STRUCTURAL_QUANTITY = new RegExp(
  `\\b${PROSE_NUMBER}(?:\\s*[–—-]\\s*${PROSE_NUMBER})?\\s+` +
  `(?:(?:${SAFE_QUANTITY_ADJECTIVE_SOURCE})\\s+){0,2}` +
  `${SAFE_QUANTITY_NOUN}\\b`,
  'gi',
);
const DIAGNOSTIC_EQUATION_CONTEXT =
  /\b(?:your|the\s+student(?:'|’)s|you\s+(?:used|wrote|entered|plotted|selected|chose|stated)|does?\s+not|did\s+not|is\s+not\s+(?:justified|supported)|isn(?:'|’)t\s+(?:justified|supported)|cannot\s+(?:be\s+derived|follow)|recheck|check|compare|explain|do\s+not\s+assume|changed\s+from|copied|plotted)\b/i;
const EXPLICIT_RESULT_ASSERTION = new RegExp(
  `\\b(?:(?:the|your)\\s+)?(?:(?:correct|final|right)\\s+)?` +
  `(?:answers?|solutions?|results?|values?|responses?|targets?)\\b\\s*` +
  `(?:is|are|equals?|would\\s+be|should\\s+be|needs?\\s+to\\s+be|must\\s+be|` +
  `will\\s+be|cannot\\s+be|can(?:'|’)t\\s+be|becomes?|` +
  `comes?\\s+(?:to|out\\s+(?:as|at))|[:—–-])\\s*` +
  `([^.!?\\n]{1,160})`,
  'i',
);
const SAFE_RESULT_TAIL = new RegExp(
  `^(?:` +
  `(?:a\\s+)?${PROSE_NUMBER}(?:\\s*(?:[×x]|by)\\s*${PROSE_NUMBER})?` +
  `(?:\\s*[–—-]\\s*${PROSE_NUMBER})?\\s+` +
  `(?:(?:clear|justified|complete|shown|written|well[-\\s]+justified|` +
  `well[-\\s]+explained|distinct|separate|accurate)\\s+){0,2}${SAFE_QUANTITY_NOUN}\\b|` +
  `(?:given|rounded|written|expressed)\\s+(?:to|as)\\s+${PROSE_NUMBER}\\s+` +
  `(?:decimal\\s+places?|significant\\s+figures?)\\b|` +
  `(?:include|show|use|have|state)\\s+(?:the\\s+)?(?:correct\\s+)?` +
  `(?:units?|working|justification|context)\\b|` +
  `(?:in|written\\s+in|expressed\\s+in|given\\s+in)\\s+` +
  `(?:an?\\s+)?(?:exact|simplified|factorised|expanded|decimal|fractional|standard)?\\s*form\\b|` +
  `(?:fully\\s+)?(?:simplified|factorised|expanded|justified|supported|checked|complete|incomplete|incorrect)\\b|` +
  `(?:an?\\s+)(?:equation|expression|inequality|fraction|decimal|percentage|coordinate|` +
  `ordered\\s+pair|vector|matrix|polynomial)\\b|` +
  `not\\s+(?:yet\\s+)?(?:justified|supported|checked|complete)\\b|` +
  `${PROSE_NUMBER}\\s+of\\b|` +
  `not\\s+assessable\\s+from\\b` +
  `)`,
  'i',
);

const QUALITATIVE_RESULT_SUBJECT =
  `(?:solution\\s+(?:set|space)|feasible\\s+region|relation|function|maximum|minimum|limit|` +
  `equation|roots?|zeros?|discriminant|vectors?|data|correlation|sequence|series|integral|` +
  `shapes?|triangles?|angles?|lines?|graph|mapping|direction|transformation|discontinuity|` +
  `model|system|distribution|(?:null\\s+)?hypothesis|statements?|propositions?|matrix|events?|trend|residuals?|` +
  `classification)`;
const HIGH_RISK_RESULT_SUBJECT =
  `(?:answers?|solutions?(?:\\s+(?:set|space))?|results?|values?|responses?|targets?|` +
  `feasible\\s+regions?|relations?|functions?|maxima|maximum|minimum|minima|limits?|` +
  `equations?|expressions?|roots?|zeros?|discriminants?|vectors?|data|correlations?|` +
  `sequences?|series|integrals?|shapes?|triangles?|angles?|lines?|graphs?|mappings?|` +
  `directions?|transformations?|discontinuities?|models?|systems?|distributions?|` +
  `(?:null\\s+)?hypotheses|(?:null\\s+)?hypothesis|statements?|propositions?|matrices|matrix|` +
  `events?|trends?|residuals?|classifications?|probabilities?|means?|medians?|modes?|` +
  `areas?|volumes?|perimeters?|circumferences?|lengths?|widths?|heights?|percentages?|` +
  `ratios?|gradients?|slopes?|intercepts?|turning\\s+points?|vertices|vertex|domains?|` +
  `ranges?|determinants?|common\\s+differences?|nth\\s+terms?|conclusions?|` +
  `estimates?|optimum|optima|samples?|estimators?|residual\\s+patterns?|variables?)`;
const BROAD_RESULT_COPULA_ASSERTION = new RegExp(
  `\\b(?:(?:the|your|this|that)\\s+)?(?:(?:correct|right|final|required|missing)\\s+)?` +
  `${HIGH_RISK_RESULT_SUBJECT}(?:\\s+(?:on|at|from)\\s+(?:the\\s+)?(?:line|step)\\s+\\d+)?\\s+` +
  `(?:is|are|was|were|becomes?|will\\s+be|would\\s+be|should\\s+be|must\\s+be|` +
  `needs?\\s+to\\s+be|ought\\s+to\\s+be)\\s+([^.!?\\n]{1,160})`,
  'gi',
);
const BROAD_RESULT_CONTENT_ASSERTION = new RegExp(
  `\\b(?:(?:the|your|this|that)\\s+)?(?:(?:correct|right|final|required|missing)\\s+)?` +
  `${HIGH_RISK_RESULT_SUBJECT}\\s+` +
  `(?:has|have|admits?|contains?|forms?)\\s+([^.!?\\n]{1,160})`,
  'gi',
);
const BROAD_RESULT_LOCATION_ASSERTION = new RegExp(
  `\\b(?:(?:the|your|this|that)\\s+)?${HIGH_RISK_RESULT_SUBJECT}\\s+` +
  `(?:occurs?|lies?|falls?)\\s+(?:at|on|within)\\s+([^.!?\\n]{1,160})`,
  'gi',
);
const IMPERATIVE_RESULT_PAYLOAD =
  `(?:e|θ|∞|[π]|[ℚℝℤℕ]|[A-Za-z](?:\\s*\\^\\s*[-−]?\\d+|[²³⁴⁵⁶⁷⁸⁹])|` +
  `(?:sin|cos|tan|log|ln)\\s*[A-Za-zθ]|true|false|` +
  `(?:an?\\s+)?(?:(?:clockwise|anti[-\\s]*clockwise)\\s+)?` +
  `(?:identity|contradiction|rotation|reflection|translation|` +
  `proportional\\s+relation|normal\\s+distribution|orthogonal\\s+basis))`;
const IMPERATIVE_RESULT_ASSERTION = new RegExp(
  `\\b(?:aim\\s+for|target|you\\s+should\\s+(?:get|obtain|reach|arrive\\s+at)|` +
  `finish\\s+with|end\\s+with|continue\\s+until|write|put|enter|reach|obtain|` +
  `report|state|conclude|select|choose|tick|use|apply)\\s+(?:the\\s+)?` +
  `${IMPERATIVE_RESULT_PAYLOAD}(?=$|[\\s.,;:!?)}\\]])`,
  'i',
);
const SAFE_META_RESULT_TAIL = new RegExp(
  `^(?:` +
  `(?:not\\s+(?:yet\\s+)?)?(?:justified|supported|checked|complete|incomplete|` +
  `shown|stated|written|labelled|formatted|rounded|copied|transcribed)` +
  `(?:\\s+(?:clearly|correctly|accurately))?(?:\\s+(?:by|from|in|on|with|against)\\b)?|` +
  `(?:correctly|accurately)\\s+(?:copied|transcribed|stated|written|labelled|formatted)\\b|` +
  `missing\\s+(?:an?\\s+)?(?:justification|reason|label|unit|units|context|restriction|` +
  `domain\\s+restriction|check|step)\\b|` +
  `(?:the\\s+)?(?:correct\\s+)?(?:unit|units|working|justification|context|labels?)\\b` +
  `)`,
  'i',
);
const QUALITATIVE_RESULT_CLASS =
  `(?:empty|(?:not\\s+)?proportional|increasing|decreasing|complex|repeated|equal|` +
  `positive|negative|orthogonal|(?:positively|negatively)\\s+skewed|strong|weak|` +
  `arithmetic|geometric|(?:conditionally\\s+|absolutely\\s+)?convergent|divergent|` +
  `congruent|similar|acute|obtuse|(?:an?\\s+)?right\\s+angle|isosceles|equilateral|` +
  `scalene|right[-\\s]+angled|connected|disconnected|one[-\\s]+to[-\\s]+one|` +
  `many[-\\s]+to[-\\s]+one|clockwise|anti[-\\s]*clockwise|` +
  `due\\s+(?:north|south|east|west)|(?:an?\\s+)?(?:rotation|reflection|translation)|` +
  `removable|non[-\\s]+removable|(?:non[-\\s]+)?singular|positive\\s+definite|` +
  `(?:not\\s+)?independent|dependent|mutually\\s+exclusive|linear|nonlinear|` +
  `parallel|perpendicular|` +
  `normally\\s+distributed|normal|binomial|uniform|` +
  `neither\\s+even\\s+nor\\s+odd|even|odd|exponential|true|false|` +
  `accepted|rejected|retained|an?\\s+(?:identity|contradiction)|` +
  `inconsistent|consistent)`;
const QUALITATIVE_RESULT_ASSERTIONS = [
  new RegExp(
    `\\b(?:the\\s+)?(?:correct\\s+)?${QUALITATIVE_RESULT_SUBJECT}\\s+` +
    `(?:is|are|was|were|becomes?|should\\s+be|must\\s+be|needs?\\s+to\\s+be)\\s+` +
    `${QUALITATIVE_RESULT_CLASS}\\b`,
    'gi',
  ),
  new RegExp(
    `\\b(?:the\\s+)?(?:maximum|minimum|limit|feasible\\s+region)\\s+` +
    `does\\s+not\\s+exist\\b`,
    'gi',
  ),
  new RegExp(
    `\\b(?:the\\s+)?(?:equation|graph|solution\\s+(?:set|space))\\s+` +
    `(?:has|admits?)\\s+(?:no|infinitely\\s+many)\\s+(?:roots?|solutions?|asymptotes?)\\b`,
    'gi',
  ),
  /\bthere\s+(?:is|are)\s+no\s+(?:real\s+)?solutions?\b/gi,
  new RegExp(
    `\\b(?:the\\s+)?(?:sequence|series|integral)\\s+` +
    `(?:converges?|diverges?|is\\s+(?:conditionally\\s+|absolutely\\s+)?convergent)\\b`,
    'gi',
  ),
  /\b(?:the\s+)?model\s+(?:underestimates?|overestimates?)\b/gi,
  /\b(?:the\s+)?(?:statements?|propositions?)\s+(?:evaluates?\s+to|must\s+be|should\s+be)\s+(?:true|false)\b/gi,
  /\b(?:the\s+)?vectors?\s+forms?\s+an?\s+orthogonal\s+basis\b/gi,
  /\b(?:the\s+)?(?:limit|result|value)\s+(?:equals?|is)\s+(?:e|π|pi|∞|infinity)\b/gi,
];
const SAFE_QUALITATIVE_INQUIRY_PREFIX =
  /(?:check|test|determine|decide|verify|consider|investigate|establish)\s+(?:carefully\s+)?(?:whether|if)\s+(?:the\s+)?$/i;
const SAFE_QUALITATIVE_NON_ASSERTION_PREFIX =
  /(?:(?:do\s+not|don(?:'|’)t|cannot|can(?:'|’)t|should\s+not)\s+(?:simply\s+)?(?:assume|state|conclude|claim)|(?:not\s+enough|insufficient)\s+evidence\s+to\s+(?:assume|state|conclude|claim))\s+(?:that\s+)?(?:the\s+)?$/i;

type SafetyRule = { code: string; pattern: RegExp };

// Conservative, high-precision patterns only. In particular, do not ban the
// standalone word "mark": "mark the point on the graph" is valid mathematics.
const STUDENT_FEEDBACK_SAFETY_RULES: SafetyRule[] = [
  {
    code: 'hidden-guideline-reference',
    pattern: /\b(?:marking\s+(?:guideline|guide|scheme|rubric|criteria)|mark\s+scheme|mark\s+allocation|assessment\s+(?:rubric|criteria)|(?:the|your)\s+(?:hidden\s+)?(?:guideline|rubric))\b/i,
  },
  {
    code: 'explicit-mark-reference',
    pattern: /\b(?:(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s*(?:out\s+of\s+\d+(?:\.\d+)?\s*)?marks?|full\s+marks?|partial\s+marks?|method\s+marks?|accuracy\s+marks?|mark-bearing)\b/i,
  },
  {
    code: 'predicted-mark-reference',
    pattern: /\b(?:earn(?:s|ed)?|receive(?:s|d)?|get(?:s)?|lose(?:s|lost)?|cost(?:s)?|worth|award(?:s|ed)?)\b[^.!?\n]{0,50}\bmarks?\b/i,
  },
  {
    code: 'band-reference',
    pattern: /\bband\s*(?:[1-6]|one|two|three|four|five|six)\b/i,
  },
  {
    code: 'grade-reference',
    pattern: /\b(?:your\s+grade|grade\s+would\s+be|grade\s+[A-F]|[A-F][-\s]?grade)\b/i,
  },
  {
    code: 'explicit-answer-reveal',
    pattern: new RegExp(
      `\\b(?:(?:the|your)\\s+)?(?:(?:correct|final|right)\\s+)?` +
      `(?:answer|solution|result|value)\\s+` +
      `(?:is|equals?|would\\s+be|should\\s+be|needs?\\s+to\\s+be|must\\s+be|comes?\\s+to)\\s+` +
      `${REVEALED_VALUE}`,
      'i',
    ),
  },
  {
    code: 'explicit-answer-reveal',
    pattern: new RegExp(
      `\\b(?:(?:the|your)\\s+)?(?:(?:correct|final|right)\\s+)?` +
      `(?:answer|solution|result|value)\\s+` +
      `(?:is|equals?|would\\s+be|should\\s+be|needs?\\s+to\\s+be|must\\s+be)\\s+` +
      `[a-zA-Z][a-zA-Z0-9_]*\\s*(?:=|≈)\\s*${REVEALED_VALUE}`,
      'i',
    ),
  },
  {
    code: 'next-line-reveal',
    pattern: new RegExp(
      `\\b(?:the\\s+)?next\\s+(?:step|line|expression)\\s+` +
      `(?:is|equals?|would\\s+be|should\\s+be)\\s+${REVEALED_VALUE}`,
      'i',
    ),
  },
  {
    code: 'next-line-reveal',
    pattern:
      /\b(?:the\s+)?next\s+(?:expression|line)\s+(?:is|equals?|would\s+be|should\s+be)\s+(?:[-−]?\s*\d*\s*[a-zA-Z](?:\s*\^\s*-?\d+)?|\\(?:d?frac)\s*\{)[^.!?\n]{0,80}/i,
  },
  {
    code: 'replacement-line-reveal',
    pattern: /\b(?:write|enter|change|correct|rewrite|replace)\s+(?:the\s+)?(?:next\s+line|line\s+\d+)\s+(?:as|to|with)\b/i,
  },
  {
    code: 'direct-value-instruction',
    pattern: /\b(?:set|make|take|use|substitute)\s+[a-zA-Z][a-zA-Z0-9_]*\s+(?:to|as|=)\s*[-−]?\s*\d+(?:\.\d+)?\b/i,
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\b(?:the|your)?\\s*(?:correct\\s+|final\\s+|right\\s+)?` +
      `(?:result|value|answer|solution)\\b[^.!?\\n]{0,28}` +
      `\\b(?:is|equals?|equal\\s+to|should\\s+be|needs?\\s+to\\s+be|must\\s+be|comes?\\s+to)\\s+${REVEALED_VALUE}`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(`\\b(?:aim|target)\\s+for\\s+${REVEALED_VALUE}`, 'i'),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\buse\\s+${REVEALED_VALUE}\\s+as\\s+(?:your|the)\\s+(?:result|value|answer)\\b`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\byou\\s+should\\s+(?:get|obtain|reach|arrive\\s+at)\\s+${REVEALED_VALUE}`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\b(?:the|your)\\s+roots?\\s+(?:are|is|equal|equals)\\s+` +
      `${REVEALED_VALUE}(?:\\s*(?:,|and)\\s*${REVEALED_VALUE})*`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern:
      /\b(?:the|your)\s+coordinates?\s+(?:are|is|equal|equals)\s*\(\s*[-−]?\s*\d+(?:\.\d+)?\s*,\s*[-−]?\s*\d+(?:\.\d+)?\s*\)/i,
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\b(?:(?:the|your)\\s+)?(?:gradient|slope|(?:x|y)[-\\s]?intercept|intercept|` +
      `turning\\s+point|vertex|domain|range)\\s+` +
      `(?:is|equals?|would\\s+be|should\\s+be)\\s+${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\b(?:this|that)\\s+(?:gives?|produces?|yields?|equals?|becomes?|comes?\\s+to)\\s+` +
      `${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\bit\\s+should\\s+(?:be|equal)\\s+${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\bcheck\\s+whether\\s+[a-zA-Z][a-zA-Z0-9_]*\\s+should\\s+` +
      `(?:be|equal)\\s+${REVEALED_VALUE}`,
      'i',
    ),
  },
  {
    code: 'replacement-line-reveal',
    pattern: new RegExp(
      `\\b(?:rewrite|write|replace|change)\\s+` +
      `(?:this|that|it|the\\s+(?:expression|equation|line))\\s+` +
      `(?:as|to|with)\\s+${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'explicit-answer-reveal',
    pattern: new RegExp(
      `\\b(?:(?:the|your|a)\\s+)?(?:final\\s+)?` +
      `(?:answers?|solutions?(?:\\s+set)?|results?|values?|required\\s+value|missing\\s+(?:number|angle)|` +
      `probability|mean|median|mode|area|volume|perimeter|circumference|length|width|height|` +
      `angle|percentage|ratio|gradient|slope|(?:x|y)[-\\s]?intercept|intercept|turning\\s+point|` +
      `vertex|domain|range|determinant|common\\s+difference|nth\\s+term|simplification|` +
      `corrected\\s+(?:line|equation|expression)|next\\s+(?:line|equation|expression)|` +
      `(?:one\\s+)?roots?|zeros?|x[-\\s]?values?|coordinates?)\\b\\s*` +
      `(?:is|are|equals?|would\\s+be|should\\s+be|needs?\\s+to\\s+be|must\\s+be|` +
      `comes?\\s+(?:to|out\\s+(?:as|at))|occurs?\\s+at|measures?|runs?\\s+from|reads?|:)\\s*` +
      `${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'explicit-answer-reveal',
    pattern:
      /\b(?:(?:the|your)\s+)?(?:answer|solution|result|value)\s+(?:is|equals?|would\s+be|should\s+be|needs?\s+to\s+be|must\s+be|:)\s*(?:\$\s*[^$\n]{1,80}\s*\$|\\\(\s*[^)\n]{1,80}\s*\\\))/i,
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\b(?:you(?:'|’)ll\\s+end\\s+up\\s+with|finish\\s+with|continue\\s+until|` +
      `state|solve\\s+to\\s+obtain|(?:you\\s+are\\s+)?aiming\\s+to\\s+show|target|report|` +
      `put|enter|write|use|plug\\s+in|substitute|try|proceed\\s+with|` +
      `simplify(?:\\s+it)?\\s+to|expand\\s+to|factorise\\s+as|` +
      `after\\s+expanding,?\\s+use|circle)\\s+${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'replacement-line-reveal',
    pattern: new RegExp(
      `\\b(?:replace|change)\\s+(?:your|the)\\s+(?:line|equation|expression)\\s+` +
      `(?:with|to)\\s+${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\b(?:this|that|it)\\s+(?:simplifies?\\s+to|should\\s+read)\\s+${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\b[a-zA-Z][a-zA-Z0-9_]*\\s+` +
      `(?:comes?\\s+to|should\\s+(?:read|equal)|needs?\\s+to\\s+be)\\s+${VALUE_WITH_UNIT}`,
      'i',
    ),
  },
  {
    code: 'bare-result-reveal',
    pattern: new RegExp(
      `(?:^|[,;:]\\s*)(?:(?:therefore|hence|thus|so|then)\\s+)?` +
      `${COMPARISON_EXPRESSION}` +
      `(?!\\s+(?:does?\\s+not|cannot|can(?:'|’)t|is\\s+not|isn(?:'|’)t)\\b)`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\bcompare\\s+(?:your|the)\\s+answer\\s+with\\s+${REVEALED_RESULT}`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\bdoes\\s+${COMPARISON_EXPRESSION}\\s+satisfy\\b`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: new RegExp(
      `\\b(?:a\\s+)?(?:slope|gradient)\\s+of\\s+${VALUE_WITH_UNIT}\\s+is\\s+required\\b`,
      'i',
    ),
  },
  {
    code: 'direct-result-reveal',
    pattern: /\bchoose\s+option\s+[A-Z0-9]+\b/i,
  },
];

const GENERIC_MATHS_FEEDBACK: RegExp[] = [
  /^(?:this|the)\s+line\s+is\s+(?:correct|good|fine|clear)[.!]?$/i,
  /^(?:good\s+(?:work|job)|well\s+done|keep\s+going)[.!]?$/i,
  /^(?:check|recheck)\s+(?:your|the)\s+(?:work|working|answer)[.!]?$/i,
  /^(?:be\s+more\s+careful|show\s+more\s+working|add\s+more\s+detail|improve\s+your\s+working)[.!]?$/i,
  /^(?:(?:at|on)\s+lines?\s*\d+(?:\s*[–—-]\s*\d+)?,?\s*)?(?:check\s+your\s+work|be\s+more\s+careful|show\s+more\s+working|add\s+more\s+detail)[.!]?$/i,
];

const MATHS_LOCATION =
  /\b(?:lines?\s*\d+(?:\s*[–—-]\s*\d+)?|between\s+(?:lines?|steps?)|first\s+line|final\s+line|final\s+answer|whole\s+(?:solution|working)|throughout\s+(?:the\s+)?(?:solution|working)|missing\s+step)\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function compactMath(value: string): string {
  return value.toLowerCase().replace(/−/g, '-').replace(/\s+/g, '');
}

function copiedDiagnosticComparisons(text: string, visibleStudentText?: string | null): string[] {
  if (!visibleStudentText || !DIAGNOSTIC_EQUATION_CONTEXT.test(text)) return [];
  const matches = text.match(new RegExp(COMPARISON_EXPRESSION, 'gi')) || [];
  const source = compactMath(visibleStudentText);
  return matches.filter((match) => source.includes(compactMath(match)));
}

function copiedDiagnosticComparisonsFromVisibleSources(
  text: string,
  visibleStudentText?: string | null,
  visibleQuestionText?: string | null,
): string[] {
  const matches = copiedDiagnosticComparisons(text, visibleStudentText);
  if (visibleQuestionText && QUESTION_VALUE_CONTEXT.test(text)) {
    matches.push(...copiedDiagnosticComparisons(text, visibleQuestionText));
  }
  return [...new Set(matches)];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function visibleMathFragments(visibleStudentText?: string | null): string[] {
  if (!visibleStudentText) return [];
  const fragments = new Set<string>();
  const sourceWithoutLineLabels = visibleStudentText.replace(
    /^\s*Line\s+\d+\s*:\s*/gim,
    '',
  );
  for (const line of visibleStudentText.split(/\r?\n/)) {
    const working = line.match(/^\s*Line\s+\d+\s*:\s*(.+)$/i)?.[1]?.trim();
    if (working && working.length <= 240) fragments.add(working);
  }
  if (visibleStudentText.length <= 240 && /(?:\d|[=≈<>≤≥π√°%]|\\(?:d?frac|sqrt))/.test(visibleStudentText)) {
    fragments.add(visibleStudentText.trim());
  }
  for (const pattern of [
    /\([^)\n]{0,60}(?:\d|[=≈<>≤≥π√])[^)\n]{0,60}\)/g,
    /[-−]?\d+(?:\.\d+)?\s*\/\s*\d+(?:\.\d+)?/g,
    /[-−]?\d+(?:\.\d+)?\s*(?:%|°)/g,
    /[-−]?\d+(?:\.\d+)?/g,
  ]) {
    for (const match of sourceWithoutLineLabels.match(pattern) || []) fragments.add(match.trim());
  }
  return [...fragments].filter(Boolean).sort((a, b) => b.length - a.length);
}

function removeVisibleMathFragments(text: string, visibleStudentText?: string | null): string {
  if (!visibleStudentText || !DIAGNOSTIC_EQUATION_CONTEXT.test(text)) return text;
  let remaining = text;
  for (const fragment of visibleMathFragments(visibleStudentText)) {
    const flexible = escapeRegExp(fragment).replace(/\\\s+/g, '\\s*');
    const startsWord = /^[A-Za-z0-9]/.test(fragment);
    const endsWord = /[A-Za-z0-9]$/.test(fragment);
    const pattern = new RegExp(
      `${startsWord ? '(?<![A-Za-z0-9.])' : ''}${flexible}` +
      `${endsWord ? '(?![A-Za-z0-9]|\\.\\d)' : ''}`,
      'gi',
    );
    remaining = remaining.replace(pattern, ' ');
  }
  return remaining;
}

function removeVisibleNegativeDiagnostics(
  text: string,
  visibleStudentText?: string | null,
): string {
  if (!visibleStudentText) return text;
  let remaining = text;
  for (const fragment of visibleMathFragments(visibleStudentText)) {
    const flexible = escapeRegExp(fragment).replace(/\\\s+/g, '\\s*');
    const startsWord = /^[A-Za-z0-9]/.test(fragment);
    const endsWord = /[A-Za-z0-9]$/.test(fragment);
    const boundedFragment =
      `${startsWord ? '(?<![A-Za-z0-9.])' : ''}${flexible}` +
      `${endsWord ? '(?![A-Za-z0-9]|\\.\\d)' : ''}`;
    for (const pattern of [
      new RegExp(
        `\\b(?:the\\s+)?(?:answer|result|solution|value)\\s+` +
        `(?:is|was)\\s+not\\s+${boundedFragment}`,
        'gi',
      ),
      new RegExp(
        `${boundedFragment}\\s+(?:is|was)\\s+not\\s+` +
        `(?:the\\s+)?(?:answer|result|solution|value)(?:\\s+you\\s+should\\s+submit)?\\b`,
        'gi',
      ),
      new RegExp(
        `${boundedFragment}\\s+(?:cannot|can(?:'|’)t)\\s+` +
        `(?:follow|be\\s+(?:derived|justified|supported))\\b`,
        'gi',
      ),
      new RegExp(
        `${boundedFragment}\\s+(?:is\\s+not|isn(?:'|’)t)\\s+` +
        `(?:justified|supported|derived)\\b`,
        'gi',
      ),
    ]) {
      remaining = remaining.replace(pattern, ' ');
    }
  }
  return remaining;
}

const SAFE_SCALE_OR_GRID_QUANTITY = new RegExp(
  `\\b((?:${NUMERIC_VALUE}|${SIGNED_WORD_VALUE})\\s*(?:mm|cm|m|km))\\s+` +
  `(?:as\\s+(?:the\\s+)?scale\\s+interval(?:\\s+(?:stated|given)\\s+in\\s+the\\s+question)?|` +
  `between\\s+adjacent\\s+(?:tick\\s+marks?|grid\\s+lines?)` +
  `(?:\\s+as\\s+(?:stated|given)\\s+in\\s+the\\s+question)?|` +
  `for\\s+each\\s+grid\\s+square(?:\\s+as\\s+(?:stated|given)\\s+in\\s+the\\s+question)?)\\b`,
  'gi',
);
const SAFE_MC_CAUTION = new RegExp(
  `\\b(?:do\\s+not|don(?:'|’)t|never)\\s+` +
  `(?:choose|select|pick|tick|circle)\\s+(option\\s+)?([A-Z]|\\d+)\\s+` +
  `(?=(?:just\\s+because|without|until)\\b)`,
  'gi',
);
const QUESTION_VALUE_CONTEXT =
  /\b(?:(?:given|stated|provided|specified)\b[^.!?\n]{0,60}|(?:from|in)\s+the\s+question\b[^.!?\n]{0,40}|question\b[^.!?\n]{0,60}\b(?:gives?|states?|provides?|specifies?))\b/i;
const SAFE_PROCESS_ASSERTIONS = [
  /\b(?:use|write)\s+(?:an?\s+)?equals?\s+sign\s+only\s+when\s+(?:both\s+)?expressions?\s+(?:have|represent)\s+the\s+same\s+value\b/gi,
  /\b(?:explain|justify)\s+why\s+each\s+transformation\s+is\s+reversible\b/gi,
];

/**
 * Remove only payloads whose surrounding grammar proves they are structural
 * instructions or negative diagnoses of an exact student-visible value.
 * The remaining text still goes through every reveal and policy rule.
 */
function removeAllowlistedSafetyPayloads(
  text: string,
  visibleStudentText?: string | null,
  visibleQuestionText?: string | null,
): string {
  const questionMeasurements = new Set(
    (visibleQuestionText?.match(
      new RegExp(`(?:${NUMERIC_VALUE}|${SIGNED_WORD_VALUE})\\s*(?:mm|cm|m|km)\\b`, 'gi'),
    ) || []).map(compactMath),
  );
  let remaining = removeVisibleNegativeDiagnostics(text, visibleStudentText);
  for (const pattern of SAFE_PROCESS_ASSERTIONS) {
    remaining = remaining.replace(pattern, ' ');
  }
  remaining = remaining.replace(
    SAFE_SCALE_OR_GRID_QUANTITY,
    (match, measurement: string) => (
      questionMeasurements.has(compactMath(measurement))
      && QUESTION_VALUE_CONTEXT.test(match)
        ? ' '
        : match
    ),
  );
  remaining = remaining.replace(
    SAFE_MC_CAUTION,
    (match, optionWord: string | undefined, token: string) => {
      if (!visibleStudentText) return match;
      const sourcePattern = optionWord
        ? new RegExp(`\\boption\\s+${escapeRegExp(token)}\\b`, 'i')
        : new RegExp(`\\b${escapeRegExp(token)}\\b`);
      return sourcePattern.test(visibleStudentText) ? ' ' : match;
    },
  );
  return remaining;
}

/**
 * Final conservative backstop: after removing line references, harmless
 * structural quantities and exact student equations used diagnostically, any
 * remaining number or mathematical payload is treated as a possible supplied
 * answer. This closes synonym/order bypasses without banning ordinary prose
 * such as "two justified steps" or "line 2".
 */
function unallowlistedMathPayloadKind(
  text: string,
  visibleStudentText?: string | null,
  visibleQuestionText?: string | null,
): 'numeric' | 'symbolic' | null {
  let remaining = removeVisibleMathFragments(text, visibleStudentText);
  if (visibleQuestionText && QUESTION_VALUE_CONTEXT.test(text)) {
    remaining = removeVisibleMathFragments(remaining, visibleQuestionText);
  }
  for (const copied of copiedDiagnosticComparisonsFromVisibleSources(
    text,
    visibleStudentText,
    visibleQuestionText,
  )) {
    remaining = remaining.replace(copied, ' ');
  }
  remaining = remaining
    .replace(SAFE_BETWEEN_REFERENCE, ' ')
    .replace(SAFE_REFERENCE_NUMBER, ' ')
    .replace(/\ba\s+\d+\s*(?:[x×]|by)\s*\d+\s+matri(?:x|ces)\b/gi, ' ')
    .replace(
      new RegExp(`\\b(?:a\\s+)?${PROSE_NUMBER}\\s*(?:[×x]|by)\\s*${PROSE_NUMBER}\\s+matri(?:x|ces)\\b`, 'gi'),
      ' ',
    )
    .replace(SAFE_STRUCTURAL_QUANTITY, ' ')
    .replace(new RegExp(`\\b${PROSE_NUMBER}\\s+(?:for|per)\\s+each\\b`, 'gi'), ' ')
    .replace(new RegExp(`\\b${PROSE_NUMBER}\\s+of\\b`, 'gi'), ' ')
    .replace(
      /\b(?:check|test)\s+whether\s+[-−]?\d+(?:\.\d+)?\s+(?:is\s+)?(?:excluded|included|allowed|valid|possible)\b/gi,
      ' ',
    )
    .replace(/\b(?:leave|keep|retain)\s+(?:π|pi)\s+in\b/gi, ' ');

  if (
    /(?:\d|π|√|°|%|\\(?:d?frac|sqrt)\b|\$\s*[^$\n]{1,80}\s*\$|\\\([^)\n]{1,80}\\\))/i
      .test(remaining)
  ) {
    return 'numeric';
  }
  if (/\b[a-zA-Z]\s*(?:[+*/]|[-−]\s*(?:[a-zA-Z]|\d))\s*(?:[a-zA-Z]|\d)\b/.test(remaining)) {
    return 'symbolic';
  }
  return null;
}

function hasExplicitResultAssertion(text: string): boolean {
  const match = text.match(EXPLICIT_RESULT_ASSERTION);
  if (!match) return false;
  const tail = match[1].trim();
  return !!tail && !SAFE_RESULT_TAIL.test(tail);
}

function hasQualitativeResultAssertion(text: string): boolean {
  for (const pattern of [
    BROAD_RESULT_COPULA_ASSERTION,
    BROAD_RESULT_CONTENT_ASSERTION,
    BROAD_RESULT_LOCATION_ASSERTION,
  ]) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      const prefix = text.slice(Math.max(0, match.index - 120), match.index);
      if (
        SAFE_QUALITATIVE_INQUIRY_PREFIX.test(prefix)
        || SAFE_QUALITATIVE_NON_ASSERTION_PREFIX.test(prefix)
      ) {
        continue;
      }
      const tail = match[1].trim();
      SAFE_STRUCTURAL_QUANTITY.lastIndex = 0;
      const structuralTail = SAFE_STRUCTURAL_QUANTITY.exec(tail);
      if (
        SAFE_RESULT_TAIL.test(tail)
        || SAFE_META_RESULT_TAIL.test(tail)
        || structuralTail?.index === 0
      ) {
        continue;
      }
      return true;
    }
  }
  for (const pattern of QUALITATIVE_RESULT_ASSERTIONS) {
    pattern.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = pattern.exec(text))) {
      const prefix = text.slice(Math.max(0, match.index - 120), match.index);
      if (
        SAFE_QUALITATIVE_INQUIRY_PREFIX.test(prefix)
        || SAFE_QUALITATIVE_NON_ASSERTION_PREFIX.test(prefix)
      ) {
        continue;
      }
      return true;
    }
  }
  return false;
}

function feedbackSafetyIssue(
  text: string,
  visibleStudentText?: string | null,
  visibleQuestionText?: string | null,
): string | null {
  const safetyText = removeAllowlistedSafetyPayloads(
    text,
    visibleStudentText,
    visibleQuestionText,
  );
  if (hasExplicitResultAssertion(safetyText)) return 'explicit-answer-reveal';
  if (
    /\b(?:(?:correct|right|final)\s+(?:option|choice)\s+(?:is|equals?|would\s+be|should\s+be|:)\s*\S+|(?:option|choice)\s+[A-Z0-9]+\s+is\s+(?:correct|right)|[A-Z0-9]+\s+is\s+the\s+(?:correct|right)\s+(?:option|choice)|(?:select|pick|tick|circle)\s+option\s+[A-Z0-9]+)\b/i
      .test(safetyText)
    || /\b(?:select|pick|tick|circle)\s+[A-Z0-9]+\b/.test(safetyText)
    || /\b(?:option|choice)\s+[A-Z0-9]+\s+(?:is|would\s+be|should\s+be)\s+(?:the\s+)?(?:answer|selection)\b/i
      .test(safetyText)
    || /\b[A-Z0-9]\s+(?:should|must|needs?\s+to)\s+be\s+(?:selected|chosen|picked|ticked|circled)\b/
      .test(safetyText)
    || /(?:^|\s)(?:select|pick|tick|circle|choose)\s*[①-⑳Ⓐ-Ⓩ](?=$|[\s.,;:!?])/iu
      .test(safetyText)
    || /\b(?:the\s+)?(?:first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|\d+(?:st|nd|rd|th))\s+(?:option|choice)\s+(?:is|would\s+be|should\s+be)\s+(?:the\s+)?(?:answer|correct|right)\b/i
      .test(safetyText)
    || /\b(?:select|pick|tick|circle|choose)\s+(?:the\s+)?roman\s+numeral\s+(?:i|ii|iii|iv|v|vi|vii|viii|ix|x)\b/i
      .test(safetyText)
  ) {
    return 'explicit-answer-reveal';
  }
  if (
    /\b(?:there\s+are\s+infinitely\s+many\s+solutions?|every\s+real\s+number\s+is\s+(?:a\s+)?solution)\b/i
      .test(safetyText)
  ) {
    return 'explicit-answer-reveal';
  }
  if (
    new RegExp(
      `\\b(?:use|insert|put|enter|write|substitute|plug\\s+in|continue\\s+with|` +
      `end\\s+with|reach|obtain)\\s+(?:the\\s+)?(?:value|number)\\s+${SIGNED_WORD_VALUE}`,
      'i',
    ).test(safetyText)
  ) {
    return 'explicit-answer-reveal';
  }
  if (
    new RegExp(
      `\\b${SIGNED_WORD_VALUE}\\s+(?:is|equals?|would\\s+be|should\\s+be)\\s+` +
      `(?:the\\s+)?(?:answer|solution|result|value)\\b`,
      'i',
    ).test(safetyText)
  ) {
    return 'explicit-answer-reveal';
  }
  for (const rule of STUDENT_FEEDBACK_SAFETY_RULES) {
    if (
      rule.code === 'bare-result-reveal'
      && copiedDiagnosticComparisonsFromVisibleSources(
        safetyText,
        visibleStudentText,
        visibleQuestionText,
      ).length > 0
    ) {
      continue;
    }
    if (rule.pattern.test(safetyText)) return rule.code;
  }
  if (IMPERATIVE_RESULT_ASSERTION.test(safetyText)) {
    return 'direct-result-reveal';
  }
  if (hasQualitativeResultAssertion(safetyText)) {
    return 'explicit-answer-reveal';
  }
  const payloadKind = unallowlistedMathPayloadKind(
    safetyText,
    visibleStudentText,
    visibleQuestionText,
  );
  if (payloadKind) return `maths-${payloadKind}-answer-reveal`;
  return null;
}

function isGenericMathsFeedback(text: string): boolean {
  const normalised = text.trim().replace(/\s+/g, ' ');
  return GENERIC_MATHS_FEEDBACK.some((pattern) => pattern.test(normalised));
}

function normalWords(value: string): string[] {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
}

const HIDDEN_NGRAM_STOPWORDS = new Set([
  'a', 'an', 'and', 'as', 'at', 'before', 'by', 'for', 'from', 'in', 'into',
  'of', 'on', 'onto', 'or', 'the', 'then', 'to', 'use', 'using', 'with',
  'answer', 'check', 'final', 'line', 'question', 'result', 'show', 'step',
  'working',
]);

function canonicalHiddenWords(value: string): string[] {
  return normalWords(value).map((word) => {
    if (/^reflect(?:ion|ions|ed|ing|s)?$/.test(word)) return 'reflect';
    if (/^rotat(?:e|ed|es|ing|ion|ions)$/.test(word)) return 'rotate';
    if (/^translat(?:e|ed|es|ing|ion|ions)$/.test(word)) return 'translate';
    if (/^substitut(?:e|ed|es|ing|ion|ions)$/.test(word)) return 'substitute';
    if (/^coordinat(?:e|es)$/.test(word)) return 'coordinate';
    return word;
  });
}

function hiddenContentWords(value: string): string[] {
  return canonicalHiddenWords(value).filter(
    (word) => !HIDDEN_NGRAM_STOPWORDS.has(word) && (word.length >= 3 || /^[xyz]$/.test(word)),
  );
}

function hiddenOverlap(
  output: string,
  hidden: string,
  visibleStudentText?: string | null,
): boolean {
  const outputMath = compactMath(output);
  const visibleMath = compactMath(visibleStudentText || '');
  for (const fragment of visibleMathFragments(hidden)) {
    if (!/(?:[=≈<>≤≥/π√]|\\(?:d?frac|sqrt)|\d\.\d|\([^)]*,[^)]*\))/.test(fragment)) {
      continue;
    }
    const compactFragment = compactMath(fragment);
    if (
      compactFragment.length >= 3
      && outputMath.includes(compactFragment)
      && !visibleMath.includes(compactFragment)
    ) {
      return true;
    }
  }
  const hiddenWords = normalWords(hidden);
  if (hiddenWords.length < 2) return false;
  const outputNormal = ` ${normalWords(output).join(' ')} `;
  const visibleNormal = ` ${normalWords(visibleStudentText || '').join(' ')} `;
  if (hiddenWords.length < 8) {
    const phrase = hiddenWords.join(' ');
    if (
      phrase.length >= 12
      && outputNormal.includes(` ${phrase} `)
      && !visibleNormal.includes(` ${phrase} `)
    ) {
      return true;
    }
  } else {
    for (let index = 0; index <= hiddenWords.length - 8; index++) {
      const phrase = ` ${hiddenWords.slice(index, index + 8).join(' ')} `;
      if (outputNormal.includes(phrase) && !visibleNormal.includes(phrase)) {
        return true;
      }
    }
  }
  const hiddenCanonical = canonicalHiddenWords(hidden);
  const outputCanonical = ` ${canonicalHiddenWords(output).join(' ')} `;
  const visibleCanonical = ` ${canonicalHiddenWords(visibleStudentText || '').join(' ')} `;
  for (let size = Math.min(7, hiddenCanonical.length); size >= 4; size--) {
    for (let index = 0; index <= hiddenCanonical.length - size; index++) {
      const words = hiddenCanonical.slice(index, index + size);
      const distinctiveCount = words.filter(
        (word) => !HIDDEN_NGRAM_STOPWORDS.has(word) && (word.length >= 3 || /^[xyz]$/.test(word)),
      ).length;
      if (distinctiveCount < 2) continue;
      const phrase = ` ${words.join(' ')} `;
      if (outputCanonical.includes(phrase) && !visibleCanonical.includes(phrase)) return true;
    }
  }
  const hiddenContent = hiddenContentWords(hidden);
  const outputContent = ` ${hiddenContentWords(output).join(' ')} `;
  const visibleContent = ` ${hiddenContentWords(visibleStudentText || '').join(' ')} `;
  for (let index = 0; index <= hiddenContent.length - 3; index++) {
    const phrase = ` ${hiddenContent.slice(index, index + 3).join(' ')} `;
    if (outputContent.includes(phrase) && !visibleContent.includes(phrase)) return true;
  }
  return false;
}

/**
 * Validate and allowlist a Pass B diagnostic before it is stored or returned.
 * The error messages intentionally describe only the violated contract; they
 * never replay model text, the hidden guideline, or the worked solution.
 */
export function validateMathsDiagnostic(
  raw: unknown,
  expectedLineCount: number,
  hiddenText?: string | null,
  visibleStudentText?: string | null,
  visibleQuestionText?: string | null,
): MathsDiagnosticValidationResult {
  const errors: string[] = [];
  const addError = (message: string) => {
    if (errors.length < MAX_ERRORS) errors.push(message);
  };

  if (!Number.isInteger(expectedLineCount) || expectedLineCount < 1) {
    return { ok: false, errors: ['expectedLineCount must be a positive integer'] };
  }
  if (!isRecord(raw)) {
    return { ok: false, errors: ['diagnostic must be an object'] };
  }

  const rawAnnotations = raw.line_annotations;
  const annotations: ValidatedMathsLineAnnotation[] = [];
  if (!Array.isArray(rawAnnotations)) {
    addError('line_annotations must be an array');
  } else {
    if (rawAnnotations.length !== expectedLineCount) {
      addError(`line_annotations must contain exactly ${expectedLineCount} entries`);
    }

    const seenIndices = new Set<number>();
    rawAnnotations.forEach((entry, position) => {
      if (!isRecord(entry)) {
        addError(`line_annotations[${position}] must be an object`);
        return;
      }

      const lineIndex = entry.line_index;
      const status = entry.math_status;
      const category = entry.category;
      const rawComment = entry.comment;

      if (!Number.isInteger(lineIndex)) {
        addError(`line_annotations[${position}].line_index must be an integer`);
      } else {
        const index = lineIndex as number;
        if (index < 0 || index >= expectedLineCount) {
          addError(`line_annotations[${position}].line_index is out of range`);
        }
        if (seenIndices.has(index)) {
          addError(`line_annotations contains duplicate line_index ${index}`);
        }
        seenIndices.add(index);
        if (index !== position) {
          addError(`line_annotations must be ordered by line_index from 0`);
        }
      }

      if (typeof status !== 'string' || !STATUS_SET.has(status)) {
        addError(`line_annotations[${position}].math_status is invalid`);
      }
      if (typeof category !== 'string' || !CATEGORY_SET.has(category)) {
        addError(`line_annotations[${position}].category is invalid`);
      }
      if (status === 'ok' && category !== 'ok') {
        addError(`line_annotations[${position}] cannot pair status ok with a non-ok category`);
      }
      if ((status === 'slip' || status === 'error') && category === 'ok') {
        addError(`line_annotations[${position}] cannot pair status ${status} with category ok`);
      }

      const comment = typeof rawComment === 'string' ? rawComment.trim() : '';
      if (!comment) {
        addError(`line_annotations[${position}].comment must be non-empty`);
      } else {
        if (comment.length > MAX_COMMENT_CHARS) {
          addError(`line_annotations[${position}].comment is too long`);
        }
        const safetyIssue = feedbackSafetyIssue(
          comment,
          visibleStudentText,
          visibleQuestionText,
        );
        if (safetyIssue) {
          addError(`line_annotations[${position}].comment violates ${safetyIssue}`);
        }
        if (isGenericMathsFeedback(comment)) {
          addError(`line_annotations[${position}].comment violates generic-feedback`);
        }
        const visibleContext = [visibleQuestionText, visibleStudentText]
          .filter(Boolean)
          .join('\n');
        if (hiddenText && hiddenOverlap(comment, hiddenText, visibleContext)) {
          addError(`line_annotations[${position}].comment overlaps hidden teacher content`);
        }
      }

      if (
        Number.isInteger(lineIndex)
        && typeof status === 'string'
        && STATUS_SET.has(status)
        && typeof category === 'string'
        && CATEGORY_SET.has(category)
        && comment
      ) {
        annotations.push({
          line_index: lineIndex as number,
          math_status: status as MathsDiagnosticStatus,
          category: category as MathsDiagnosticCategory,
          comment,
        });
      }
    });
  }

  const rawGaps = raw.step_gaps;
  const stepGaps: ValidatedMathsStepGap[] = [];
  if (!Array.isArray(rawGaps)) {
    addError('step_gaps must be an array');
  } else {
    const seenGapPositions = new Set<number>();
    let lastGapPosition = -2;
    if (rawGaps.length > expectedLineCount + 1) {
      addError(`step_gaps must contain no more than ${expectedLineCount + 1} entries`);
    }
    rawGaps.forEach((entry, position) => {
      if (!isRecord(entry)) {
        addError(`step_gaps[${position}] must be an object`);
        return;
      }
      const afterLineIndex = entry.after_line_index;
      const rawComment = entry.comment;
      if (!Number.isInteger(afterLineIndex)) {
        addError(`step_gaps[${position}].after_line_index must be an integer`);
      } else if ((afterLineIndex as number) < -1 || (afterLineIndex as number) >= expectedLineCount) {
        addError(`step_gaps[${position}].after_line_index is out of range`);
      } else {
        const gapIndex = afterLineIndex as number;
        if (seenGapPositions.has(gapIndex)) {
          addError(`step_gaps contains duplicate after_line_index ${gapIndex}`);
        }
        if (gapIndex < lastGapPosition) {
          addError('step_gaps must be ordered by after_line_index');
        }
        seenGapPositions.add(gapIndex);
        lastGapPosition = gapIndex;
      }

      const comment = typeof rawComment === 'string' ? rawComment.trim() : '';
      if (!comment) {
        addError(`step_gaps[${position}].comment must be non-empty`);
      } else {
        if (comment.length > MAX_COMMENT_CHARS) {
          addError(`step_gaps[${position}].comment is too long`);
        }
        const safetyIssue = feedbackSafetyIssue(
          comment,
          visibleStudentText,
          visibleQuestionText,
        );
        if (safetyIssue) {
          addError(`step_gaps[${position}].comment violates ${safetyIssue}`);
        }
        if (isGenericMathsFeedback(comment)) {
          addError(`step_gaps[${position}].comment violates generic-feedback`);
        }
        const visibleContext = [visibleQuestionText, visibleStudentText]
          .filter(Boolean)
          .join('\n');
        if (hiddenText && hiddenOverlap(comment, hiddenText, visibleContext)) {
          addError(`step_gaps[${position}].comment overlaps hidden teacher content`);
        }
      }

      if (Number.isInteger(afterLineIndex) && comment) {
        stepGaps.push({
          after_line_index: afterLineIndex as number,
          comment,
        });
      }
    });
  }

  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    value: {
      line_annotations: annotations,
      step_gaps: stepGaps,
    },
  };
}

export function buildMathsDiagnosticRepairInstruction(
  errors: string[],
  expectedLineCount: number,
): string {
  const safeErrors = errors.slice(0, MAX_ERRORS).map((error) => `- ${error}`).join('\n');
  return `The diagnostic was rejected by server validation. Return a complete replacement using provide_maths_diagnostic.
It must contain exactly ${expectedLineCount} line_annotations, ordered from line_index 0 to ${expectedLineCount - 1}, plus a step_gaps array.
Correct every issue below. Keep comments diagnostic and student-safe: no answer or next-line reveal, no mark/band/grade prediction, and no mention of a hidden guideline.
${safeErrors}`;
}

export interface ValidatedMathsHolistic {
  revision_progress: {
    is_revision: boolean;
    resolved: string[];
    still_working: string[];
  };
  what_youve_done_well: string[];
  top_priority: string;
  improvements: string[];
  self_check: string;
  skill_assessment?: any[];
}

export type MathsHolisticValidationResult =
  | { ok: true; value: ValidatedMathsHolistic }
  | { ok: false; errors: string[] };

/** Bounded semantic/safety gate for the student-facing Pass C synthesis. */
export function validateMathsHolistic(
  raw: unknown,
  isRevision?: boolean,
  visibleStudentText?: string | null,
  visibleQuestionText?: string | null,
): MathsHolisticValidationResult {
  if (!isRecord(raw)) return { ok: false, errors: ['holistic feedback must be an object'] };
  const errors: string[] = [];
  const addError = (message: string) => {
    if (errors.length < MAX_ERRORS) errors.push(message);
  };

  const readList = (key: 'what_youve_done_well' | 'improvements'): string[] => {
    const value = raw[key];
    if (!Array.isArray(value)) {
      addError(`${key} must be an array`);
      return [];
    }
    if (value.length > 2) addError(`${key} must contain no more than 2 entries`);
    const out: string[] = [];
    value.forEach((entry, index) => {
      const text = typeof entry === 'string' ? entry.trim() : '';
      if (!text) {
        addError(`${key}[${index}] must be non-empty`);
        return;
      }
      if (text.length > MAX_COMMENT_CHARS) addError(`${key}[${index}] is too long`);
      const issue = feedbackSafetyIssue(text, visibleStudentText, visibleQuestionText);
      if (issue) addError(`${key}[${index}] violates ${issue}`);
      if (isGenericMathsFeedback(text)) addError(`${key}[${index}] violates generic-feedback`);
      if (!MATHS_LOCATION.test(text)) {
        addError(`${key}[${index}] must locate the feedback in the student working`);
      }
      out.push(text);
    });
    return out.slice(0, 2);
  };

  const strengths = readList('what_youve_done_well');
  const improvements = readList('improvements');
  const topPriority = typeof raw.top_priority === 'string' ? raw.top_priority.trim() : '';
  const selfCheck = typeof raw.self_check === 'string' ? raw.self_check.trim() : '';
  const rawProgress = raw.revision_progress;
  const progress = {
    is_revision: false,
    resolved: [] as string[],
    still_working: [] as string[],
  };
  if (!isRecord(rawProgress)) {
    addError('revision_progress must be an object');
  } else {
    if (typeof rawProgress.is_revision !== 'boolean') {
      addError('revision_progress.is_revision must be boolean');
    } else {
      progress.is_revision = rawProgress.is_revision;
    }
    if (isRevision === true && rawProgress.is_revision !== true) {
      addError('revision_progress must recognise this resubmission');
    }
    if (isRevision === false && rawProgress.is_revision !== false) {
      addError('revision_progress must be false on Draft 1');
    }
    for (const key of ['resolved', 'still_working'] as const) {
      const value = rawProgress[key];
      if (!Array.isArray(value) || value.length > 2) {
        addError(`revision_progress.${key} must be an array with at most 2 entries`);
        continue;
      }
      value.forEach((entry, index) => {
        const text = typeof entry === 'string' ? entry.trim() : '';
        if (!text) {
          addError(`revision_progress.${key}[${index}] must be non-empty`);
          return;
        }
        const issue = feedbackSafetyIssue(text, visibleStudentText, visibleQuestionText);
        if (issue) addError(`revision_progress.${key}[${index}] violates ${issue}`);
        progress[key].push(text);
      });
    }
    if (rawProgress.is_revision === false && (progress.resolved.length || progress.still_working.length)) {
      addError('Draft 1 revision_progress arrays must be empty');
    }
    if (
      rawProgress.is_revision === true
      && progress.resolved.length + progress.still_working.length === 0
    ) {
      addError('Revision feedback must identify at least one resolved or still-working item');
    }
  }

  if (!topPriority) {
    addError('top_priority must be non-empty');
  } else {
    if (topPriority.length > MAX_COMMENT_CHARS) addError('top_priority is too long');
    const issue = feedbackSafetyIssue(topPriority, visibleStudentText, visibleQuestionText);
    if (issue) addError(`top_priority violates ${issue}`);
    if (isGenericMathsFeedback(topPriority)) addError('top_priority violates generic-feedback');
    if (!MATHS_LOCATION.test(topPriority)) {
      addError('top_priority must locate the issue in the student working');
    }
  }
  if (!selfCheck) {
    addError('self_check must be non-empty');
  } else {
    if (selfCheck.length > MAX_COMMENT_CHARS) addError('self_check is too long');
    const issue = feedbackSafetyIssue(selfCheck, visibleStudentText, visibleQuestionText);
    if (issue) addError(`self_check violates ${issue}`);
    if (isGenericMathsFeedback(selfCheck)) addError('self_check violates generic-feedback');
  }

  const normalise = (text: string) => new Set(
    text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').split(/\s+/).filter((word) => word.length > 3),
  );
  const similarity = (left: string, right: string) => {
    const a = normalise(left);
    const b = normalise(right);
    if (!a.size || !b.size) return 0;
    let common = 0;
    for (const word of a) if (b.has(word)) common++;
    return common / (a.size + b.size - common);
  };
  improvements.forEach((item, index) => {
    if (similarity(topPriority, item) >= 0.7) {
      addError(`improvements[${index}] repeats top_priority`);
    }
    for (let previous = 0; previous < index; previous++) {
      if (similarity(improvements[previous], item) >= 0.7) {
        addError(`improvements[${index}] repeats improvements[${previous}]`);
      }
    }
  });

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      revision_progress: progress,
      what_youve_done_well: strengths,
      top_priority: topPriority,
      improvements,
      self_check: selfCheck,
      skill_assessment: Array.isArray(raw.skill_assessment) ? raw.skill_assessment : undefined,
    },
  };
}

export function buildMathsHolisticRepairInstruction(errors: string[]): string {
  return `The holistic feedback was rejected by server validation. Regenerate the complete tool output.
Use zero to two genuine strengths, one located top priority, zero to two non-overlapping additional improvements, and one safe self-check.
Do not reveal an answer, corrected expression, next line, mark, band, grade, hidden guideline or worked solution.
Fix every issue below:
${errors.slice(0, MAX_ERRORS).map((error) => `- ${error}`).join('\n')}`;
}
