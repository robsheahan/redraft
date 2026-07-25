/**
 * Extract NESA task verbs from a question string.
 *
 * Multi-word verbs (e.g. "critically analyse") are matched before their
 * single-word parts so the longer match wins. Returns verbs in the order they
 * appear in the question.
 */

// Multi-word verbs must come first so they match before their single-word parts
export const TASK_VERBS = [
  'compare and contrast', 'critically analyse', 'critically evaluate', 'account for',
  'analyse', 'analyze', 'appreciate', 'apply', 'assess',
  'calculate', 'clarify', 'classify', 'compare', 'construct', 'contrast',
  'deduce', 'define', 'demonstrate', 'describe', 'discuss', 'distinguish',
  'evaluate', 'examine', 'explain', 'extract', 'extrapolate',
  'identify', 'interpret', 'investigate', 'justify',
  'outline', 'predict', 'propose', 'recall', 'recommend', 'recount',
  'summarise', 'synthesize', 'synthesise',
];

export function extractTaskVerbs(question: string): string[] {
  const found: { verb: string; index: number; end: number }[] = [];
  for (const v of TASK_VERBS) {
    const pattern = v
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/\s+/g, '\\s+');
    const re = new RegExp(`\\b${pattern}\\b`, 'gi');
    let match: RegExpExecArray | null;
    while ((match = re.exec(question)) !== null) {
      found.push({ verb: v, index: match.index, end: match.index + match[0].length });
    }
  }

  if (found.length === 0) return [];

  // Prefer the longest phrase only where matches physically overlap. A later
  // standalone "analyse" remains visible even when the question also says
  // "critically analyse" in a different clause.
  const selected: typeof found = [];
  for (const candidate of found.sort((a, b) => a.index - b.index || b.end - b.index - (a.end - a.index))) {
    if (selected.some((other) => candidate.index < other.end && candidate.end > other.index)) continue;
    selected.push(candidate);
  }

  const seen = new Set<string>();
  return selected
    .sort((a, b) => a.index - b.index)
    .filter(f => {
      if (seen.has(f.verb)) return false;
      seen.add(f.verb);
      return true;
    })
    .map(f => f.verb);
}
