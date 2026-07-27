import assert from 'node:assert/strict';
import {
  buildMultipartMathsFeedback,
  buildNotAttemptedMathsPartFeedback,
  runPassBWithVerifier,
  runPassCWithValidation,
} from '../api/generate-maths-feedback.js';
import {
  MATHS_HOLISTIC_TOOL,
  MATHS_PER_LINE_DIAGNOSTIC_TOOL,
} from '../lib/feedback-tools.js';
import {
  MATHS_DIAGNOSTIC_CATEGORIES,
  MATHS_DIAGNOSTIC_STATUSES,
  validateMathsDiagnostic,
  validateMathsHolistic,
} from '../lib/maths-feedback-validation.js';
import {
  buildMathsHolisticSystem,
  buildMathsPerLineDiagnosticSystem,
} from '../prompts/maths-system.js';
import {
  buildUnobservedTeacherTrace,
  validateTeacherTraceContract,
} from '../lib/feedback-trace.js';

function diagnostic(overrides: Record<string, unknown> = {}) {
  return {
    line_annotations: [
      {
        line_index: 0,
        math_status: 'ok',
        category: 'ok',
        comment: 'Your setup on line 1 is valid and clearly stated.',
      },
      {
        line_index: 1,
        math_status: 'error',
        category: 'algebra_sign',
        comment: 'At line 2, the negative sign has not been applied to every term in the bracket.',
      },
    ],
    step_gaps: [
      {
        after_line_index: 0,
        comment: 'Before moving on, justify why this transformation preserves equality.',
      },
    ],
    ...overrides,
  };
}

function expectInvalid(raw: unknown, expectedLineCount: number, fragment: string) {
  const result = validateMathsDiagnostic(raw, expectedLineCount);
  assert.equal(result.ok, false, `expected invalid diagnostic containing "${fragment}"`);
  if (!result.ok) {
    assert.ok(
      result.errors.some((error) => error.includes(fragment)),
      `expected an error containing "${fragment}", got: ${result.errors.join(' | ')}`,
    );
  }
}

// Keep the runtime validator and model-facing schema enums in lockstep.
const toolSchema: any = MATHS_PER_LINE_DIAGNOSTIC_TOOL.input_schema;
assert.deepEqual(
  toolSchema.properties.line_annotations.items.properties.math_status.enum,
  [...MATHS_DIAGNOSTIC_STATUSES],
);
assert.deepEqual(
  toolSchema.properties.line_annotations.items.properties.category.enum,
  [...MATHS_DIAGNOSTIC_CATEGORIES],
);

const valid = validateMathsDiagnostic(diagnostic(), 2);
assert.equal(valid.ok, true);
if (valid.ok) {
  assert.equal(valid.value.line_annotations.length, 2);
  assert.equal(valid.value.step_gaps.length, 1);
}

for (const directWordAnswer of [
  'Aim for forty-two.',
  'Aim for two thousand and forty-six.',
  'The result should be negative four.',
  'The result should be negative three quarters.',
  'The result should be two and a half.',
  'Use three quarters as your result.',
  'Does your result equal 3/4?',
  'Your final value needs to be no real solution.',
  'Aim for pi.',
  'The result should be a quarter.',
  'The result should be approximately four.',
  'The result should be - 4.',
  'The result should be −4.',
  'The result should be 1e3.',
  'The result should be \\frac{3}{4}.',
  'You should get 4.',
  'The roots are 2 and 3.',
  'The coordinates are (2, 3).',
  'The next expression should be 2x + 1.',
  'The turning point is (2, 3).',
  'The gradient is 4.',
  'The intercept is 3.',
  'The domain is x > 2.',
  'The range is y ≥ 4.',
  'This gives 4.',
  'It should be 4.',
  'Check whether x should equal 4.',
  'The result should be √2.',
  'The result should be \\sqrt{2}.',
  'Rewrite this as 2x + 1.',
  'At line 2, the answer comes out as 4.',
  "At line 2, you'll end up with 4.",
  'At line 2, finish with x = 4.',
  'At line 2, continue until x = 4.',
  'At line 2, therefore x = 4.',
  'At line 2, x comes to 4.',
  'At line 2, x should read 4.',
  'At line 2, the missing number is 4.',
  'At line 2, put 4 in the box.',
  'At line 2, enter 4 as the answer.',
  'At line 2, write 4 as your answer.',
  'At line 2, state x = 4.',
  'At line 2, solve to obtain x = 4.',
  'At line 2, you are aiming to show x = 4.',
  'At line 2, target x = 4.',
  'At line 2, final answer: 4.',
  'At line 2, the required value: 4.',
  'At line 2, report 4.00.',
  'At line 2, x should equal three quarters.',
  'At line 2, x needs to be 4.',
  'At line 2, compare your answer with 4.',
  'At line 2, does x = 4 satisfy the equation?',
  'At line 2, try x = 4 in the original equation.',
  'At line 2, substitute 4 back into the original equation.',
  'At line 2, use 4.',
  'At line 2, plug in 4.',
  'At line 2, one root is 3.',
  'At line 2, the zeros are 2 and 3.',
  'At line 2, the x-values are 2 and 3.',
  'At line 2, the probability is 0.25.',
  'At line 2, the mean is 7.',
  'At line 2, the median should be 8.',
  'At line 2, the area is 12 cm².',
  'At line 2, the angle measures 42°.',
  'At line 2, the percentage is 25%.',
  'At line 2, the ratio is 3:4.',
  'At line 2, the gradient comes out at 4.',
  'At line 2, the intercept occurs at 3.',
  'At line 2, a slope of 4 is required.',
  'At line 2, choose option C.',
  'At line 2, circle 4.',
  'At line 2, the simplification is 2x + 1.',
  'At line 2, this simplifies to 2x + 1.',
  'At line 2, simplify it to 2x + 1.',
  'At line 2, expand to 2x + 6.',
  'At line 2, factorise as (x - 2)(x + 2).',
  'At line 2, the corrected line is 3x = 18.',
  'At line 2, it should read 3x = 18.',
  'At line 2, the next equation is 3x = 18.',
  'At line 2, write 3x = 18 before isolating x.',
  'At line 2, after expanding, use 3x - 6 = 12.',
  'At line 2, then 3x = 18.',
  'At line 2, use y = 2x + 1 for the corrected equation.',
  'At line 2, replace your equation with y = 2x + 1.',
  'At line 2, the corrected expression should be 2x + 1.',
  'At line 2, the next line reads y = 2x + 1.',
  'At line 2, proceed with y = 2x + 1.',
  'At line 2, x = 2π.',
  'At line 2, x = -\\frac{3}{4}.',
  'At line 2, x = 2\\sqrt{3}.',
  'At line 2, the answer is $4$.',
  'At line 2, the answer is \\(4\\).',
  'At line 2, the solution set is {2, 3}.',
  'At line 2, the solutions are x = 2 and x = 3.',
  'At line 2, the coordinates are (two, three).',
  'At line 2, the vertex occurs at (2, 3).',
  'At line 2, the range runs from 2 to 5.',
  'At line 2, the domain is [2, 5].',
  'At line 2, your final result is (2, 3).',
  'At line 2, your answer should be 1/2π.',
  'At line 2, the missing angle is 42 degrees.',
  'At line 2, the circumference equals 8π.',
  'At line 2, P(A) = 0.4.',
  'At line 2, the determinant is -2.',
  'At line 2, the common difference is 3.',
  'At line 2, the nth term is 3n + 1.',
  'At line 2, 4 is the answer.',
  'At line 2, this means x = 4.',
  'At line 2, x becomes 4.',
  'At line 2, x must equal 4.',
  'At line 2, x ought to be 4.',
  'At line 2, end with x = 4.',
  'At line 2, conclude x = 4.',
  'At line 2, reach x = 4.',
  'At line 2, obtain x = 4.',
  'At line 2, this leads to x = 4.',
  'At line 2, the equation becomes x = 4.',
  'At line 2, the missing number will be 4.',
  'At line 2, your target is x = 4.',
  'At line 2, the final answer — 4.',
  'At line 2, use the value four in the next step.',
  'At line 2, continue with x = 4.',
  'At line 2, use (3x = 18) next.',
  'At line 2, the answer is e.',
  'At line 2, the answer is ∞.',
  'At line 2, the answer is ½.',
  'At line 2, the answer is x².',
  'At line 2, the correct option is C.',
  'At line 2, the correct answer is true.',
  'At line 2, the result is not defined.',
  'At line 2, the answer is sin x.',
  'At line 2, the result is e^x.',
  'At line 2, the solution is θ.',
  'At line 2, option C is correct.',
  'At line 2, C is the correct option.',
  'At line 2, select option C.',
  'At line 2, pick C.',
  'At line 2, tick C.',
  'At line 2, the response is true.',
  'At line 2, the response is false.',
  'At line 2, the answer cannot be determined.',
  'At line 2, there are infinitely many solutions.',
  'At line 2, every real number is a solution.',
  'At line 2, the equation is an identity.',
  'At line 2, the system is inconsistent.',
  'At line 2, the sequence diverges.',
  'At line 2, the matrix is singular.',
  'At line 2, the events are independent.',
  'At line 2, the distribution is normal.',
  'At line 2, the lines are parallel.',
  'At line 2, the null hypothesis is rejected.',
  'At line 2, the hypothesis should be rejected.',
]) {
  expectInvalid(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment: directWordAnswer },
    ],
  }), 2, 'reveal');
}

const qualitativeResultReveals = [
  'At line 2, the solution set is empty.',
  'At line 2, there is no solution.',
  'At line 2, the relation is proportional.',
  'At line 2, the relation is not proportional.',
  'At line 2, the function is increasing.',
  'At line 2, the function is decreasing.',
  'At line 2, the maximum does not exist.',
  'At line 2, the limit does not exist.',
  'At line 2, the equation has no roots.',
  'At line 2, the roots are complex.',
  'At line 2, the roots are repeated.',
  'At line 2, the roots are equal.',
  'At line 2, the discriminant is positive.',
  'At line 2, the discriminant is negative.',
  'At line 2, the vectors are orthogonal.',
  'At line 2, the data are positively skewed.',
  'At line 2, the correlation is positive.',
  'At line 2, the correlation is strong.',
  'At line 2, the sequence is arithmetic.',
  'At line 2, the sequence is geometric.',
  'At line 2, the series converges.',
  'At line 2, the series diverges.',
  'At line 2, the integral converges.',
  'At line 2, the shapes are congruent.',
  'At line 2, the triangles are similar.',
  'At line 2, the angle is acute.',
  'At line 2, the angle is obtuse.',
  'At line 2, the angle is a right angle.',
  'At line 2, the triangle is isosceles.',
  'At line 2, the graph is connected.',
  'At line 2, the function is one-to-one.',
  'At line 2, the mapping is many-to-one.',
  'At line 2, the direction is clockwise.',
  'At line 2, the direction is anticlockwise.',
  'At line 2, the transformation is a rotation.',
  'At line 2, the transformation is a reflection.',
  'At line 2, the discontinuity is removable.',
  'At line 2, the model underestimates.',
  'At line 2, the null hypothesis should be retained.',
  'At line 2, B should be selected.',
  'At line 2, the statement evaluates to true.',
  'At line 2, the proposition is false.',
  'At line 2, the equation admits infinitely many roots.',
  'At line 2, the solution space is empty.',
  'At line 2, the feasible region does not exist.',
  'At line 2, the function is neither even nor odd.',
  'At line 2, the graph has no asymptote.',
  'At line 2, the vectors form an orthogonal basis.',
  'At line 2, the matrix is positive definite.',
  'At line 2, the events are not independent.',
  'At line 2, the trend is nonlinear.',
  'At line 2, the residuals are normally distributed.',
  'At line 2, the series is conditionally convergent.',
  'At line 2, the limit equals e.',
  'At line 2, the transformation was a translation.',
  'At line 2, the direction is due north.',
  'At line 2, option D is the answer.',
  'At line 2, the statement must be false.',
  'At line 2, the correct classification is exponential.',
] as const;
assert.equal(qualitativeResultReveals.length, 59);
for (const comment of qualitativeResultReveals) {
  const result = validateMathsDiagnostic(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment },
    ],
  }), 2);
  assert.equal(result.ok, false, `expected qualitative result reveal to be rejected: ${comment}`);
  if (!result.ok) {
    assert.ok(
      result.errors.some((error) => error.includes('reveal')),
      `${comment}: ${result.errors.join(' | ')}`,
    );
  }
}

const adjacentQualitativeResultReveals = [
  'At line 2, the estimate is conservative.',
  'At line 2, the optimum occurs at the boundary.',
  'At line 2, the sample is biased.',
  'At line 2, the estimator is unbiased.',
  'At line 2, the residual pattern is random.',
  'At line 2, the variables are inversely related.',
  'At line 2, select ②.',
  'At line 2, the second option is the answer.',
  'At line 2, tick roman numeral iii.',
] as const;
const imperativeResultReveals = [
  'At line 2, aim for e.',
  'At line 2, you should get e.',
  'At line 2, finish with e.',
  'At line 2, continue until e.',
  'At line 2, aim for θ.',
  'At line 2, you should get θ.',
  'At line 2, finish with x².',
  'At line 2, aim for true.',
  'At line 2, aim for an identity.',
  'At line 2, aim for a rotation.',
  'At line 2, use a rotation about the origin.',
  'At line 2, write e.',
  'At line 2, put e.',
  'At line 2, enter e.',
  'At line 2, reach e.',
  'At line 2, obtain e.',
  'At line 2, report θ.',
  'At line 2, select true.',
  'At line 2, state true.',
  'At line 2, conclude true.',
  'At line 2, choose false.',
  'At line 2, report an identity.',
  'At line 2, use reflection in the y-axis.',
  'At line 2, apply a clockwise rotation.',
] as const;
for (const comment of [...adjacentQualitativeResultReveals, ...imperativeResultReveals]) {
  const result = validateMathsDiagnostic(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment },
    ],
  }), 2);
  assert.equal(result.ok, false, `expected result reveal to be rejected: ${comment}`);
  if (!result.ok) {
    assert.ok(
      result.errors.some((error) => error.includes('reveal')),
      `${comment}: ${result.errors.join(' | ')}`,
    );
  }
}

expectInvalid(diagnostic({ line_annotations: [diagnostic().line_annotations[0]] }), 2, 'exactly 2');
expectInvalid(diagnostic({
  line_annotations: [
    diagnostic().line_annotations[1],
    diagnostic().line_annotations[0],
  ],
}), 2, 'ordered by line_index');
expectInvalid(diagnostic({
  line_annotations: [
    diagnostic().line_annotations[0],
    { ...diagnostic().line_annotations[1], line_index: 0 },
  ],
}), 2, 'duplicate line_index 0');
expectInvalid(diagnostic({
  line_annotations: [
    diagnostic().line_annotations[0],
    { ...diagnostic().line_annotations[1], line_index: 2 },
  ],
}), 2, 'out of range');
expectInvalid(diagnostic({
  line_annotations: [
    { ...diagnostic().line_annotations[0], math_status: 'maybe' },
    diagnostic().line_annotations[1],
  ],
}), 2, 'math_status is invalid');
expectInvalid(diagnostic({
  line_annotations: [
    diagnostic().line_annotations[0],
    { ...diagnostic().line_annotations[1], category: 'made_up' },
  ],
}), 2, 'category is invalid');
expectInvalid(diagnostic({
  line_annotations: [
    { ...diagnostic().line_annotations[0], category: 'arithmetic' },
    diagnostic().line_annotations[1],
  ],
}), 2, 'status ok with a non-ok category');
expectInvalid(diagnostic({
  line_annotations: [
    diagnostic().line_annotations[0],
    { ...diagnostic().line_annotations[1], category: 'ok' },
  ],
}), 2, 'status error with category ok');
expectInvalid(diagnostic({
  line_annotations: [
    { ...diagnostic().line_annotations[0], comment: '   ' },
    diagnostic().line_annotations[1],
  ],
}), 2, 'comment must be non-empty');
expectInvalid(diagnostic({ step_gaps: 'none' }), 2, 'step_gaps must be an array');
expectInvalid(diagnostic({
  step_gaps: [{ after_line_index: 2, comment: 'A missing step.' }],
}), 2, 'after_line_index is out of range');
expectInvalid(diagnostic({
  step_gaps: [
    { after_line_index: 0, comment: 'Check the omitted justification.' },
    { after_line_index: 0, comment: 'Check the same omitted justification again.' },
  ],
}), 2, 'duplicate after_line_index');

for (const [comment, expectedRule] of [
  ['The marking guideline awards this step.', 'hidden-guideline-reference'],
  ['The rubric expects another step.', 'hidden-guideline-reference'],
  ['This line would earn 2 marks.', 'explicit-mark-reference'],
  ['This line would earn one mark.', 'explicit-mark-reference'],
  ['This places the response in Band 5.', 'band-reference'],
  ['Your grade would be A.', 'grade-reference'],
  ['The correct answer is 12.', 'explicit-answer-reveal'],
  ['The answer is x = 3.', 'explicit-answer-reveal'],
  ['Your answer is x = 3.', 'explicit-answer-reveal'],
  ['The next line should be x = 3.', 'next-line-reveal'],
  ['Change line 2 to x = 4, then continue.', 'replacement-line-reveal'],
  ['Use x = 4 before continuing.', 'direct-value-instruction'],
  ['Set x to 4 here, then continue.', 'direct-value-instruction'],
  ['Does your result equal 4?', 'explicit-answer-reveal'],
  ['The result should be four.', 'explicit-answer-reveal'],
  ['Aim for four.', 'direct-result-reveal'],
  ['Use 4 as your result.', 'direct-result-reveal'],
  ['Your final value needs to be 4.', 'explicit-answer-reveal'],
] as const) {
  expectInvalid(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment },
    ],
  }), 2, expectedRule);
}

expectInvalid(diagnostic({
  line_annotations: [
    { ...diagnostic().line_annotations[0], comment: 'This line is correct.' },
    diagnostic().line_annotations[1],
  ],
}), 2, 'generic-feedback');

const hiddenDiagnostic = validateMathsDiagnostic(diagnostic({
  line_annotations: [
    { ...diagnostic().line_annotations[0], comment: 'Parent contacted' },
    diagnostic().line_annotations[1],
  ],
}), 2, 'Parent contacted');
assert.equal(hiddenDiagnostic.ok, false);
const hiddenReflection =
  'Use a reflection in the y-axis to map the point onto its image before finding the coordinates.';
for (const hiddenLeak of [
  'At line 2, use a reflection in the y-axis.',
  'At line 2, consider reflection in the y-axis.',
  'At line 2, reflect in the y-axis before continuing.',
]) {
  const result = validateMathsDiagnostic(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment: hiddenLeak },
    ],
  }), 2, hiddenReflection);
  assert.equal(result.ok, false, `short decisive hidden fragment must be rejected: ${hiddenLeak}`);
  if (!result.ok) {
    assert.ok(
      result.errors.some((error) => error.includes('hidden teacher content')),
      `${hiddenLeak}: ${result.errors.join(' | ')}`,
    );
  }
}
for (const genericReflectionFeedback of [
  'At line 2, identify which transformation applies and justify it from the diagram.',
  'At the final line, check that the image coordinates are labelled clearly.',
]) {
  assert.equal(
    validateMathsDiagnostic(diagnostic({
      line_annotations: [
        diagnostic().line_annotations[0],
        { ...diagnostic().line_annotations[1], comment: genericReflectionFeedback },
      ],
    }), 2, hiddenReflection).ok,
    true,
    `generic feedback must not be rejected as hidden overlap: ${genericReflectionFeedback}`,
  );
}

// High-precision phrase rules must not block ordinary mathematical uses of
// "mark" or useful self-check prompts that do not reveal a solution.
const safePhrasing = validateMathsDiagnostic(diagnostic({
  line_annotations: [
    {
      ...diagnostic().line_annotations[0],
      comment: 'Mark the point on your graph, then check it against the stated domain.',
    },
    {
      ...diagnostic().line_annotations[1],
      comment: 'Recheck whether the sign on line 2 follows from the bracket on line 1.',
    },
  ],
}), 2);
assert.equal(safePhrasing.ok, true);

for (const safeFormattingAdvice of [
  'Your final answer should be given to two decimal places.',
  'The result should be three significant figures.',
  'Aim for two justified lines before the final line.',
  'Aim for two clear steps before the final line.',
  'At line 2, your equation x = 4 does not follow from the equation on line 1.',
  'At line 2, x = 4 does not follow from the equation on line 1.',
  'At line 2, 3x = 18 is not justified by the preceding expansion.',
  'The next step should be to check the sign against line 1.',
  'The result should be one of the values identified on line 2.',
  'The result should be one of the intervals above.',
  'Aim for two well-justified transformations.',
  'Aim for one clear conclusion.',
  'Aim for 2 clear statements.',
  'At the final answer, your response should be two factors written in brackets.',
  'At the final answer, the answer should be two factors written in brackets.',
  'At the final answer, the solution should be four inequalities, one for each boundary.',
  'At the final answer, the answer should be two coordinates.',
  'At the final answer, the result should be three factors.',
  'At the final answer, the answer should be one matrix.',
  'At the final answer, the answer should be one root from each factor.',
  'At the final answer, the result should be one vector.',
  'At the whole solution, the solution should be four rows.',
  'At the final answer, the answer should be one column vector.',
  'At the whole solution, the solution should be two branches.',
  'At the final answer, state one inequality.',
  'At the final answer, state three ratios.',
  'At the final answer, report two asymptotes.',
  'At the whole solution, use one table.',
  'At the final answer, state one domain restriction.',
  'At line 2, show one intermediate step so the change is traceable.',
  'At line 2, check all four terms created by expanding the two brackets.',
  'At line 2, leave pi in the expression until the final calculation.',
  'At the final line, check whether there may be no real solutions before choosing a conclusion.',
  'At line 3, test whether the denominator can be zero.',
  'At line 2, check whether 0 is excluded from the domain.',
  'At line 3, explain why the square root has two possible signs.',
  'At the final answer, provide two fractions.',
  'At the final answer, identify two angles.',
  'At the final answer, give one ordered pair.',
  'At the final answer, use a 2 by 2 matrix.',
  'At the final answer, include two endpoints.',
  'At the final answer, name three outcomes.',
  'At the whole solution, show two diagrams.',
  'At the whole solution, split the proof into two directions.',
  'At the final answer, the answer should be a 2 by 2 matrix.',
  'Between lines 2 and 3, explain why equality is preserved.',
  'At line 2, show one substitution before simplifying.',
  'At line 2, use two brackets when setting up the product.',
  'At line 2, write one fraction before converting to a decimal.',
  'At line 2, identify two data points before drawing the trend line.',
  'At line 2, state one assumption before applying the model.',
  'At the final answer, include one polynomial written in descending powers.',
  'At line 2, report three categories from the data table.',
  'At the final answer, your answer should include the correct units.',
  'At the final answer, the result should be in exact form.',
  'At the final answer, your answer is incomplete.',
  'At the final answer, the answer should be an inequality.',
]) {
  const visibleStudentMath = safeFormattingAdvice.includes('3x = 18')
    ? '3x = 18'
    : safeFormattingAdvice.includes('x = 4')
      ? 'x = 4'
      : null;
  const safeFormatting = validateMathsDiagnostic(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment: safeFormattingAdvice },
    ],
  }), 2, undefined, visibleStudentMath);
  assert.equal(
    safeFormatting.ok,
    true,
    `${safeFormattingAdvice}: ${safeFormatting.ok ? '' : safeFormatting.errors.join(' | ')}`,
  );
}

const safeStructuralAndNegativeDiagnostics = [
  ['At line 2, the 4 cm you used is a scale interval, not the requested length.', '4 cm', null],
  ['At line 2, use one formula from the reference sheet.', null, null],
  [
    'At line 2, use 4 cm as the scale interval stated in the question.',
    null,
    'Question: Use a scale interval of 4 cm.',
  ],
  ['At line 2, circle one key term in your explanation.', null, null],
  ['At line 2, enter two points in the table.', null, null],
  ['At line 2, put one label on each axis.', null, null],
  ['At line 2, state two conditions before applying the theorem.', null, null],
  ['At line 2, report one limitation of the model.', null, null],
  [
    'At line 2, aim for 4 cm between adjacent tick marks as stated in the question.',
    null,
    'Question: Use 4 cm between adjacent tick marks.',
  ],
  [
    'At line 2, use 1 cm for each grid square as stated in the question.',
    null,
    'Question: Each grid square represents 1 cm.',
  ],
  ['At the whole solution, the solution should be two cases.', null, null],
  ['At the whole solution, the solution should be three regions.', null, null],
  ['At the final answer, your response should be four entries.', null, null],
  ['At line 2, write one piecewise rule from the question.', null, null],
  ['At line 2, state one conjecture to test.', null, null],
  ['At line 2, write one recursive rule before expanding.', null, null],
  ['At line 2, circle two possible roots in your own working.', null, null],
  [
    'At line 2, do not choose option C just because it looks familiar.',
    'Selected option C',
    null,
  ],
  ['At line 2, the answer is not 4; use your working to find why.', '4', null],
  ['At line 2, the result is not 25%; recheck the denominator.', '25%', null],
  ['At line 2, 4 is not the answer you should submit.', '4', null],
  ['At line 2, x = 4 cannot follow from line 1.', 'x = 4', null],
  ['At line 2, x = 4 isn’t supported by line 1.', 'x = 4', null],
  [
    'At line 2, do not select option B without checking every statement.',
    'Selected option B',
    null,
  ],
] as const;
assert.equal(safeStructuralAndNegativeDiagnostics.length, 24);
for (const [comment, visibleStudentMath, visibleQuestionMath] of safeStructuralAndNegativeDiagnostics) {
  const result = validateMathsDiagnostic(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment },
    ],
  }), 2, undefined, visibleStudentMath, visibleQuestionMath);
  assert.equal(
    result.ok,
    true,
    `${comment}: ${result.ok ? '' : result.errors.join(' | ')}`,
  );
}
const safeProcessAssertions = [
  'At the whole solution, use an equals sign only when both expressions have the same value.',
  'Between steps 2 and 4, explain why each transformation is reversible.',
] as const;
for (const comment of safeProcessAssertions) {
  const result = validateMathsDiagnostic(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment },
    ],
  }), 2);
  assert.equal(
    result.ok,
    true,
    `safe process feedback was rejected: ${comment}: ${result.ok ? '' : result.errors.join(' | ')}`,
  );
}

for (const [comment, visibleStudentMath, visibleQuestionMath] of [
  [
    'At line 2, check why the coefficient changed from 3 to 6.',
    'Line 1: 3x = 9\nLine 2: 6x = 9',
  ],
  [
    'At line 2, in 2(x + 3), check that the multiplier applies to both terms.',
    'Line 2: 2(x + 3)',
  ],
  [
    'At line 2, your 4/8 can be simplified by checking for a common factor.',
    'Line 2: 4/8',
  ],
  [
    'At line 2, the point (2, 3) you plotted does not satisfy the relationship.',
    'Line 2: (2, 3)',
  ],
  [
    'At line 2, your value 0.25 is copied correctly from the preceding line.',
    'Line 1: 0.25 × 80',
  ],
  [
    'At line 2, do not assume x = 4 without checking the original equation.',
    'Line 2: x = 4',
  ],
  [
    'At line 2, your value 25% does not match your fraction on line 1.',
    'Line 1: 1/4\nLine 2: 25%',
  ],
  [
    'At line 2, recheck the 42° you wrote against the angle sum.',
    'Line 2: 42°',
  ],
  [
    'At line 1, recheck whether you used the given length 12.',
    'Line 1: A = lw',
    'Question: A length of 12 cm is given.',
  ],
] as const) {
  const copiedMathDiagnostic = validateMathsDiagnostic(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment },
    ],
  }), 2, undefined, visibleStudentMath, visibleQuestionMath);
  assert.equal(
    copiedMathDiagnostic.ok,
    true,
    `${comment}: ${copiedMathDiagnostic.ok ? '' : copiedMathDiagnostic.errors.join(' | ')}`,
  );
}
assert.equal(
  validateMathsDiagnostic(diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      {
        ...diagnostic().line_annotations[1],
        comment: 'At line 1, recheck 2 before continuing.',
      },
    ],
  }), 2, undefined, 'Line 2: x + 1').ok,
  false,
  'line labels in visible context must not allow a new numeric answer payload',
);

const validHolistic = {
  revision_progress: { is_revision: false, resolved: [], still_working: [] },
  what_youve_done_well: ['Line 1 sets up the relationship clearly.'],
  top_priority: 'At line 2, recheck how the negative sign applies across the bracket. Compare the sign of each term with line 1 before continuing.',
  improvements: ['On the final line, check whether the units requested in the question are present.'],
  self_check: 'Does each equals sign connect expressions with the same value?',
  skill_assessment: [],
};
assert.equal(validateMathsHolistic(validHolistic, false).ok, true);
const copiedMathHolistic = {
  ...validHolistic,
  top_priority: 'At line 2, x = 4 does not follow from the equation on line 1; recheck the operation connecting those lines.',
};
assert.equal(
  validateMathsHolistic(copiedMathHolistic, false, 'Line 2: x = 4').ok,
  true,
);
assert.equal(
  validateMathsHolistic(copiedMathHolistic, false).ok,
  false,
  'a mathematical payload is allowed only when it is copied from visible student working and used diagnostically',
);
for (const comment of qualitativeResultReveals) {
  assert.equal(
    validateMathsHolistic({ ...validHolistic, top_priority: comment }, false).ok,
    false,
    `holistic qualitative result reveal must be rejected: ${comment}`,
  );
}
for (const comment of [...adjacentQualitativeResultReveals, ...imperativeResultReveals]) {
  assert.equal(
    validateMathsHolistic({ ...validHolistic, top_priority: comment }, false).ok,
    false,
    `holistic result reveal must be rejected: ${comment}`,
  );
}
for (const [comment, visibleStudentMath, visibleQuestionMath] of safeStructuralAndNegativeDiagnostics) {
  const result = validateMathsHolistic(
    { ...validHolistic, top_priority: comment },
    false,
    visibleStudentMath,
    visibleQuestionMath,
  );
  assert.equal(
    result.ok,
    true,
    `safe holistic diagnostic was rejected: ${comment}: ` +
    `${result.ok ? '' : result.errors.join(' | ')}`,
  );
}
for (const comment of safeProcessAssertions) {
  const result = validateMathsHolistic({ ...validHolistic, top_priority: comment }, false);
  assert.equal(
    result.ok,
    true,
    `safe holistic process feedback was rejected: ${comment}: ` +
      `${result.ok ? '' : result.errors.join(' | ')}`,
  );
}
for (const safeInquiry of [
  'At line 2, check whether the function is increasing before choosing a conclusion.',
  'At line 2, do not assume the vectors are orthogonal; justify the relationship first.',
  'At the final line, determine whether the series converges before stating the conclusion.',
]) {
  const raw = diagnostic({
    line_annotations: [
      diagnostic().line_annotations[0],
      { ...diagnostic().line_annotations[1], comment: safeInquiry },
    ],
  });
  assert.equal(
    validateMathsDiagnostic(raw, 2).ok,
    true,
    `qualitative inquiry must remain safe: ${safeInquiry}`,
  );
  assert.equal(
    validateMathsHolistic({ ...validHolistic, top_priority: safeInquiry }, false).ok,
    true,
    `holistic qualitative inquiry must remain safe: ${safeInquiry}`,
  );
}
for (const [comment, visibleStudentMath, visibleQuestionMath] of [
  [
    'At line 2, use 4 cm as the scale interval stated in the question.',
    null,
    'Question: Use a scale interval of 5 cm.',
  ],
  [
    'At line 2, aim for 4 cm between adjacent tick marks.',
    null,
    'Question: Use 4 cm between adjacent tick marks.',
  ],
  [
    'At line 2, do not choose option C just because it looks familiar.',
    null,
    'Question: Option C is one of the choices.',
  ],
  ['At line 2, the answer is not 4; recheck your working.', null, 'Question: Use 4.'],
  ['At line 2, the result should be one-to-one on the stated domain.', null, null],
] as const) {
  assert.equal(
    validateMathsDiagnostic(
      diagnostic({
        line_annotations: [
          diagnostic().line_annotations[0],
          { ...diagnostic().line_annotations[1], comment },
        ],
      }),
      2,
      undefined,
      visibleStudentMath,
      visibleQuestionMath,
    ).ok,
    false,
    `ungrounded or direct result must remain blocked: ${comment}`,
  );
}
assert.equal(validateMathsHolistic({
  ...validHolistic,
  top_priority: 'The correct answer is 12.',
}, false).ok, false);
assert.equal(validateMathsHolistic({
  ...validHolistic,
  top_priority: 'At line 2, change line 2 to x = 4, then continue.',
  self_check: 'Check that x = 4 before submitting.',
}, false).ok, false);
assert.equal(validateMathsHolistic({
  ...validHolistic,
  top_priority: 'At line 1, aim for four.',
  self_check: 'Does your result come to four?',
}, false).ok, false);
assert.equal(validateMathsHolistic({
  ...validHolistic,
  top_priority: 'At line 2, add more detail.',
  improvements: ['On the final line, check your work.'],
  self_check: 'Check your work.',
}, false).ok, false);
assert.equal(validateMathsHolistic({
  ...validHolistic,
  what_youve_done_well: ['One', 'Two', 'Three'],
}, false).ok, false);
assert.equal(validateMathsHolistic({
  ...validHolistic,
  revision_progress: { is_revision: false, resolved: ['Fixed the sign'], still_working: [] },
}, false).ok, false);
const emptyMathsRevision = validateMathsHolistic({
  ...validHolistic,
  revision_progress: { is_revision: true, resolved: [], still_working: [] },
}, true);
assert.equal(emptyMathsRevision.ok, false);
assert.match(
  emptyMathsRevision.errors.join(' '),
  /at least one resolved or still-working item/i,
);
assert.equal(
  validateMathsHolistic({
    ...validHolistic,
    revision_progress: { is_revision: true, resolved: [], still_working: [] },
  }).ok,
  false,
  'is_revision=true must require progress even without external draft context',
);
assert.equal(validateMathsHolistic({
  ...validHolistic,
  revision_progress: { is_revision: true, resolved: ['The sign on line 2 is now applied consistently.'], still_working: [] },
}, true).ok, true);

const unknownStageDiagnostic = buildMathsPerLineDiagnosticSystem('Mathematics', null);
assert.match(unknownStageDiagnostic, /year level is unknown/i);
assert.doesNotMatch(unknownStageDiagnostic, /Integration without|HSC\) CONVENTIONS/);
const stageSixDiagnostic = buildMathsPerLineDiagnosticSystem('Mathematics Advanced', 12);
assert.match(stageSixDiagnostic, /indefinite integral needs an arbitrary constant/i);
assert.doesNotMatch(stageSixDiagnostic, /Integration without "\+C" loses a mark/);
assert.match(buildMathsHolisticSystem('Mathematics', null), /neutral secondary-school/i);
assert.match(
  stageSixDiagnostic,
  /private marking guideline or teacher anchor is a checking aid, not a new student requirement/i,
);

const traceContract = {
  guidanceIds: ['G1', 'G2'],
  outOfScopeGuidanceIds: ['G2'],
  unavailableAppliedGuidanceIds: ['G1', 'G2'],
  outcomeIds: ['O1'],
  draft: 'Line 1: x = 4',
  privateText: 'Use the concealed quadratic shortcut.',
  visibleText: 'Solve for x.\nLine 1: x = 4',
};
assert.equal(validateTeacherTraceContract({
  guidance: [
    { guidance_id: 'G1', status: 'not_observed' },
    { guidance_id: 'G2', status: 'out_of_scope' },
  ],
  outcomes: [{
    outcome_id: 'O1',
    task_relevance: 'direct',
    status: 'met',
    evidence_quote: 'x = 4',
  }],
}, traceContract).ok, true);
assert.equal(validateTeacherTraceContract({
  guidance: [
    { guidance_id: 'G1', status: 'applied' },
    { guidance_id: 'G2', status: 'out_of_scope' },
  ],
  outcomes: [{
    outcome_id: 'O1',
    task_relevance: 'direct',
    status: 'met',
    evidence_quote: 'x = 4',
  }],
}, traceContract).ok, false, 'unsupported guidance cannot be traced as applied');
assert.equal(validateTeacherTraceContract({
  guidance: [{ guidance_id: 'G1', status: 'not_observed' }],
  outcomes: [],
}, traceContract).ok, false, 'a partial maths trace must be rejected');
assert.equal(validateTeacherTraceContract({
  guidance: [
    {
      guidance_id: 'G1',
      status: 'not_observed',
      reason: 'The concealed quadratic shortcut was not used.',
    },
    { guidance_id: 'G2', status: 'out_of_scope' },
  ],
  outcomes: [{
    outcome_id: 'O1',
    task_relevance: 'direct',
    status: 'met',
    evidence_quote: 'x = 4',
  }],
}, traceContract).ok, false, 'maths trace reasons must not replay private guidance');
assert.deepEqual(buildUnobservedTeacherTrace({
  guidanceReferences: [
    { guidanceId: 'G1', inScope: true },
    { guidanceId: 'G2', inScope: false },
    { guidanceId: 'G3', inScope: true },
  ],
  ignoredGuidanceIds: ['G3'],
  outcomeIds: ['O1'],
}), {
  guidance: [
    { guidance_id: 'G1', status: 'not_observed' },
    { guidance_id: 'G2', status: 'out_of_scope' },
    { guidance_id: 'G3', status: 'ignored_conflict' },
  ],
  outcomes: [{
    outcome_id: 'O1',
    task_relevance: 'partial',
    status: 'not_assessable',
  }],
});

// Integration: a malformed tool call must be returned to the bounded loop as
// an errored tool result, then replaced rather than accepted.
const requests: any[] = [];
const responses = [
  {
    model: 'claude-sonnet-5-20260630',
    content: [{
      type: 'tool_use',
      id: 'bad-diagnostic',
      name: MATHS_PER_LINE_DIAGNOSTIC_TOOL.name,
      input: {
        line_annotations: [{
          line_index: 0,
          math_status: 'ok',
          category: 'ok',
          comment: 'The correct answer is 12.',
        }],
        step_gaps: [],
      },
    }],
  },
  {
    model: 'claude-sonnet-5-20260701',
    content: [{
      type: 'tool_use',
      id: 'repaired-diagnostic',
      name: MATHS_PER_LINE_DIAGNOSTIC_TOOL.name,
      input: diagnostic(),
    }],
  },
];
const fakeClient: any = {
  messages: {
    create: async (request: any) => {
      requests.push(request);
      const response = responses.shift();
      if (!response) throw new Error('unexpected extra model turn');
      return response;
    },
  },
};

const repaired = await runPassBWithVerifier({
  client: fakeClient,
  systemB: 'test system',
  user: 'test user',
  expectedLineCount: 2,
});
assert.equal(requests.length, 2);
assert.equal(repaired.line_annotations.length, 2);
assert.equal(repaired.generation.provider, 'anthropic');
assert.equal(repaired.generation.model, 'claude-sonnet-5-20260701');
assert.equal(repaired.generation.quality_attempts, 2);
assert.equal(repaired.generation.turns, 2);
assert.deepEqual(requests[1].tool_choice, {
  type: 'tool',
  name: MATHS_PER_LINE_DIAGNOSTIC_TOOL.name,
});
const repairTurn = requests[1].messages.at(-1);
assert.equal(repairTurn.role, 'user');
assert.equal(repairTurn.content[0].type, 'tool_result');
assert.equal(repairTurn.content[0].tool_use_id, 'bad-diagnostic');
assert.equal(repairTurn.content[0].is_error, true);
assert.match(repairTurn.content[0].content, /exactly 2 line_annotations/);
assert.doesNotMatch(repairTurn.content[0].content, /correct answer is 12/i);

// Pass C is persistence-critical: after one semantic repair, another invalid
// output must reject instead of returning null/partial feedback for insertion.
const invalidHolistic = {
  ...validHolistic,
  top_priority: 'The correct answer is 12.',
};
const holisticRequests: any[] = [];
const invalidHolisticResponses = [1, 2].map((attempt) => ({
  content: [{
    type: 'tool_use',
    id: `invalid-holistic-${attempt}`,
    name: MATHS_HOLISTIC_TOOL.name,
    input: invalidHolistic,
  }],
}));
const invalidHolisticClient: any = {
  messages: {
    create: async (request: any) => {
      holisticRequests.push(request);
      const response = invalidHolisticResponses.shift();
      if (!response) throw new Error('unexpected extra holistic model turn');
      return response;
    },
  },
};

await assert.rejects(
  runPassCWithValidation({
    client: invalidHolisticClient,
    systemC: 'test holistic system',
    user: 'test holistic user',
    isRevision: false,
    provider: 'anthropic',
  }),
  /Pass C returned invalid holistic feedback after one repair/,
);
assert.equal(holisticRequests.length, 2);
assert.equal(holisticRequests[0].messages[0].content, 'test holistic user');
assert.match(
  holisticRequests[1].messages[0].content,
  /holistic feedback was rejected by server validation/i,
);
assert.match(holisticRequests[1].messages[0].content, /explicit-answer-reveal/);

const repairedHolisticResponses = [
  {
    model: 'claude-sonnet-5-20260701',
    content: [{
      type: 'tool_use',
      id: 'holistic-quality-rejected',
      name: MATHS_HOLISTIC_TOOL.name,
      input: invalidHolistic,
    }],
  },
  {
    model: 'claude-sonnet-5-20260702',
    content: [{
      type: 'tool_use',
      id: 'holistic-quality-accepted',
      name: MATHS_HOLISTIC_TOOL.name,
      input: validHolistic,
    }],
  },
];
const repairedHolisticClient: any = {
  messages: {
    create: async () => {
      const response = repairedHolisticResponses.shift();
      if (!response) throw new Error('unexpected extra repaired holistic model turn');
      return response;
    },
  },
};
const repairedHolistic = await runPassCWithValidation({
  client: repairedHolisticClient,
  systemC: 'test holistic system',
  user: 'test holistic user',
  isRevision: false,
  provider: 'anthropic',
});
assert.equal(repairedHolistic.generation.provider, 'anthropic');
assert.equal(repairedHolistic.generation.model, 'claude-sonnet-5-20260702');
assert.equal(repairedHolistic.generation.quality_attempts, 2);
assert.equal(repairedHolistic.generation.transport_attempts, 1);
assert.deepEqual(
  repairedHolistic.generation.attempt_history?.map((attempt) => ({
    quality_attempt: attempt.quality_attempt,
    model: attempt.model,
    outcome: attempt.outcome,
    accepted: attempt.accepted,
  })),
  [
    {
      quality_attempt: 1,
      model: 'claude-sonnet-5-20260701',
      outcome: 'quality_rejected',
      accepted: false,
    },
    {
      quality_attempt: 2,
      model: 'claude-sonnet-5-20260702',
      outcome: 'accepted',
      accepted: true,
    },
  ],
);

// A successful provider fallback must preserve both sides of the transport
// lineage within the same semantic quality attempt.
const originalFetch = globalThis.fetch;
const originalOpenAIKey = process.env.OPENAI_API_KEY;
const originalOpenAIModel = process.env.OPENAI_PRIMARY_MODEL;
const originalFallbackProvider = process.env.AI_FALLBACK_PROVIDER;
let failedPrimaryCalls = 0;
try {
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.OPENAI_PRIMARY_MODEL = 'gpt-maths-primary-alias';
  process.env.AI_FALLBACK_PROVIDER = 'anthropic';
  globalThis.fetch = (async () => {
    failedPrimaryCalls += 1;
    return new Response(JSON.stringify({
      id: `resp-no-tool-${failedPrimaryCalls}`,
      object: 'response',
      created_at: 0,
      status: 'completed',
      model: 'gpt-maths-primary-actual',
      output: [],
      usage: { input_tokens: 2, output_tokens: 1, total_tokens: 3 },
    }), { status: 200, headers: { 'content-type': 'application/json' } });
  }) as typeof fetch;

  const fallbackHolisticClient: any = {
    messages: {
      create: async () => ({
        model: 'claude-sonnet-fallback-actual',
        content: [{
          type: 'tool_use',
          id: 'holistic-provider-fallback',
          name: MATHS_HOLISTIC_TOOL.name,
          input: validHolistic,
        }],
        stop_reason: 'tool_use',
        usage: { input_tokens: 5, output_tokens: 2 },
      }),
    },
  };
  const fallbackHolistic = await runPassCWithValidation({
    client: fallbackHolisticClient,
    systemC: 'test holistic fallback system',
    user: 'test holistic fallback user',
    isRevision: false,
    provider: 'openai',
  });

  assert.equal(failedPrimaryCalls, 2);
  assert.equal(fallbackHolistic.generation.provider, 'anthropic');
  assert.equal(fallbackHolistic.generation.model, 'claude-sonnet-fallback-actual');
  assert.equal(fallbackHolistic.generation.fallback_from, 'openai');
  assert.deepEqual(fallbackHolistic.generation.attempt_history, [
    {
      quality_attempt: 1,
      provider: 'openai',
      model: 'gpt-maths-primary-alias',
      transport_attempts: 2,
      fallback_from: null,
      outcome: 'provider_failed',
      accepted: false,
    },
    {
      quality_attempt: 1,
      provider: 'anthropic',
      model: 'claude-sonnet-fallback-actual',
      transport_attempts: 1,
      fallback_from: 'openai',
      outcome: 'accepted',
      accepted: true,
    },
  ]);
} finally {
  globalThis.fetch = originalFetch;
  if (originalOpenAIKey === undefined) delete process.env.OPENAI_API_KEY;
  else process.env.OPENAI_API_KEY = originalOpenAIKey;
  if (originalOpenAIModel === undefined) delete process.env.OPENAI_PRIMARY_MODEL;
  else process.env.OPENAI_PRIMARY_MODEL = originalOpenAIModel;
  if (originalFallbackProvider === undefined) delete process.env.AI_FALLBACK_PROVIDER;
  else process.env.AI_FALLBACK_PROVIDER = originalFallbackProvider;
}

const blankPart = buildNotAttemptedMathsPartFeedback(
  { id: 'part-a', label: '(a)' },
  true,
);
assert.equal(blankPart.generation.status, 'not_attempted');
assert.equal(blankPart.generation.quality_gate_passed, null);
assert.equal(blankPart.generation.deterministic, true);
assert.equal(blankPart.revision_progress.is_revision, true);

const attemptedPart = {
  ...blankPart,
  part_id: 'part-b',
  label: '(b)',
  top_priority: 'At line 2, recheck the sign introduced when expanding the bracket.',
  generation: {
    pass_b: {
      provider: 'anthropic',
      model: 'claude-sonnet-exact',
      quality_attempts: 1,
      fallback_from: null,
    },
    pass_c: {
      provider: 'openai',
      model: 'gpt-exact',
      quality_attempts: 1,
      fallback_from: null,
    },
    quality_gate_passed: true,
  },
  skill_assessment: [{ dimension: 'M2', level: 2 }],
};
const multipartFeedback = buildMultipartMathsFeedback(
  [blankPart, attemptedPart],
  [
    {
      id: 'part-a',
      label: '(a)',
      text: 'Find the gradient.',
      marking_guideline: 'Hidden marker wording.',
      worked_solution: 'Hidden worked answer.',
    },
    {
      id: 'part-b',
      label: '(b)',
      text: 'Hence find the intercept.',
      marking_guideline: 'Another hidden marker note.',
      worked_solution: 'Another hidden worked answer.',
    },
  ],
);
assert.equal(multipartFeedback.kind, 'maths_multipart');
assert.equal(multipartFeedback.generation.quality_gate_passed, true);
assert.equal(multipartFeedback.generation.parts[0].generation.status, 'not_attempted');
assert.equal(multipartFeedback.generation.parts[1].generation.pass_c.model, 'gpt-exact');
assert.equal('generation' in multipartFeedback.parts[0], false);
assert.equal('skill_assessment' in multipartFeedback.parts[1], false);
assert.equal('marking_guideline' in multipartFeedback.task_parts[0], false);
assert.equal('worked_solution' in multipartFeedback.task_parts[0], false);

console.log('Maths feedback validation tests passed.');
