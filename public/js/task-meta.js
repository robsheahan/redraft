/*
 * Shared rendering helpers for task description + syllabus outcomes.
 *
 * `window.TaskOutcomes` is the structured editor API. The older
 * `normaliseOutcomesInput()` string-array helper remains available while the
 * task forms migrate to structured outcomes.
 */
(function () {
  const MAX_TASK_OUTCOMES = 12;
  const MAX_OUTCOME_DESCRIPTOR_LENGTH = 1000;
  const MAX_OUTCOME_ID_LENGTH = 96;
  const MAX_SYLLABUS_TEXT_LENGTH = 200;
  const MAX_SYLLABUS_URL_LENGTH = 1000;
  const OUTCOME_CODE_RE =
    /^[A-Z][A-Z0-9]{1,11}(?:\.\d{1,2})?(?:-[A-Z0-9]{1,12}){1,4}$/;
  const OUTCOME_CODE_SCAN_RE =
    /[A-Z][A-Z0-9]{1,11}(?:\.\d{1,2})?(?:\s*[-–—]\s*[A-Z0-9]{1,12}(?![a-z])){1,4}/g;
  const LEADING_CODE_FALLBACK_RE =
    /^([A-Za-z][A-Za-z0-9]{1,11}(?:\.\d{1,2})?(?:\s*[-–—]\s*[A-Za-z0-9]{1,12}){1,4})(?=$|[\s:|–—-])/;
  const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/;

  // Section heading markers (Section 1:, Part A:, Step 2., Stage 3 —).
  const SECTION_MARKER_RE = /(^|\n|[\s])((?:Section|Part|Step|Stage)\s+(?:\d+|[A-Z]))[:.\-–—]/g;

  function cleanWhitespace(value) {
    return typeof value === 'string'
      ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
      : '';
  }

  function pushOutcomeIssue(issues, severity, code, message, details) {
    issues.push(Object.assign({
      severity: severity || 'error',
      code: code,
      message: message,
    }, details || {}));
  }

  function normaliseOutcomeCode(value) {
    const code = cleanWhitespace(value)
      .toUpperCase()
      .replace(/[–—]/g, '-')
      .replace(/\s*-\s*/g, '-');
    if (
      !code ||
      code.length > 64 ||
      !/\d/.test(code) ||
      !OUTCOME_CODE_RE.test(code)
    ) return null;
    return code;
  }

  function isOutcomeCode(value) {
    return normaliseOutcomeCode(value) !== null;
  }

  function scanOutcomeCodes(text) {
    const matches = [];
    const regex = new RegExp(OUTCOME_CODE_SCAN_RE.source, 'g');
    let match;
    while ((match = regex.exec(text)) !== null) {
      const raw = match[0];
      const start = match.index;
      const previous = start > 0 ? text[start - 1] : '';
      const next = text[start + raw.length] || '';
      if (previous && /[A-Z0-9]/.test(previous)) continue;
      if (next && /[a-z0-9]/.test(next)) continue;
      const code = normaliseOutcomeCode(raw);
      if (code) matches.push({ code: code, start: start, end: start + raw.length });
    }
    return matches;
  }

  // Heuristic: is this line a noise/table-header fragment we should drop?
  // Strips known boilerplate phrases and sees if anything substantive remains.
  function isNoiseLine(line) {
    const stripped = String(line || '')
      .replace(/nesa/gi, '')
      .replace(/syllabus\s+outcomes?(\s+assessed)?:?/gi, '')
      .replace(/^outcomes?(\s+assessed)?:?$/gi, '')
      .replace(/outcome\s+code:?/gi, '')
      .replace(/descriptors?:?/gi, '')
      .replace(/[\s:|.\-–—]+/g, '')
      .trim();
    return stripped.length === 0;
  }

  function stripEntryDecoration(value) {
    return String(value || '').replace(/^\s*[-*•]\s*/, '').trim();
  }

  function splitOutcomeText(raw) {
    const text = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n').trim() : '';
    if (!text) return [];
    const codes = scanOutcomeCodes(text);
    const entries = [];

    if (codes.length) {
      const prefix = stripEntryDecoration(text.slice(0, codes[0].start));
      if (prefix) {
        prefix
          .split('\n')
          .map(stripEntryDecoration)
          .filter(line => line && !isNoiseLine(line))
          .forEach(line => entries.push(line));
      }
      codes.forEach((located, index) => {
        const nextStart = index + 1 < codes.length ? codes[index + 1].start : text.length;
        const segment = stripEntryDecoration(text.slice(located.start, nextStart));
        if (segment && !isNoiseLine(segment)) entries.push(segment);
      });
      return entries;
    }

    return text
      .split('\n')
      .map(stripEntryDecoration)
      .filter(line => line && !isNoiseLine(line));
  }

  function extractLeadingCode(value) {
    const exact = scanOutcomeCodes(value).find(match => match.start === 0);
    if (exact) {
      return {
        code: exact.code,
        rest: value.slice(exact.end).replace(/^[\s:|–—-]+/, '').trim(),
      };
    }
    const fallback = value.match(LEADING_CODE_FALLBACK_RE);
    const code = fallback ? normaliseOutcomeCode(fallback[1]) : null;
    if (!fallback || !code) return null;
    return {
      code: code,
      rest: value.slice(fallback[0].length).replace(/^[\s:|–—-]+/, '').trim(),
    };
  }

  function limitedText(raw, max, issues, index, label) {
    const text = cleanWhitespace(raw);
    if (!text) return undefined;
    if (text.length <= max) return text;
    pushOutcomeIssue(
      issues,
      label === 'descriptor' ? 'error' : 'warning',
      label === 'descriptor' ? 'descriptor_too_long' : 'metadata_truncated',
      label.charAt(0).toUpperCase() + label.slice(1) + ' is longer than ' + max + ' characters.',
      { index: index },
    );
    return text.slice(0, max).trim();
  }

  function sourceUrl(raw, issues, index) {
    const text = limitedText(raw, MAX_SYLLABUS_URL_LENGTH, issues, index, 'source URL');
    if (!text) return undefined;
    try {
      const parsed = new URL(text);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('protocol');
      return parsed.toString();
    } catch (_error) {
      pushOutcomeIssue(
        issues,
        'warning',
        'invalid_source_url',
        'Outcome source URL must be an absolute HTTP(S) URL.',
        { index: index },
      );
      return undefined;
    }
  }

  function normaliseSyllabus(raw, issues, index) {
    const nested = raw.syllabus && typeof raw.syllabus === 'object' && !Array.isArray(raw.syllabus)
      ? raw.syllabus
      : {};
    const syllabusText = typeof raw.syllabus === 'string' ? raw.syllabus : undefined;
    const syllabus = {};
    const year = Number(nested.year != null ? nested.year : raw.syllabus_year);

    syllabus.id = limitedText(
      nested.id != null ? nested.id : raw.syllabus_id,
      MAX_SYLLABUS_TEXT_LENGTH, issues, index, 'syllabus id',
    );
    syllabus.title = limitedText(
      nested.title != null ? nested.title : (syllabusText != null ? syllabusText : raw.syllabus_title),
      MAX_SYLLABUS_TEXT_LENGTH, issues, index, 'syllabus title',
    );
    syllabus.version = limitedText(
      nested.version != null ? nested.version : raw.syllabus_version,
      MAX_SYLLABUS_TEXT_LENGTH, issues, index, 'syllabus version',
    );
    if (Number.isInteger(year) && year >= 1900 && year <= 2200) syllabus.year = year;
    syllabus.stage = limitedText(
      nested.stage != null ? nested.stage : raw.stage,
      MAX_SYLLABUS_TEXT_LENGTH, issues, index, 'stage',
    );
    syllabus.course = limitedText(
      nested.course != null ? nested.course : raw.course,
      MAX_SYLLABUS_TEXT_LENGTH, issues, index, 'course',
    );
    syllabus.source_url = sourceUrl(
      nested.source_url != null
        ? nested.source_url
        : (nested.sourceUrl != null
          ? nested.sourceUrl
          : (raw.source_url != null ? raw.source_url : raw.sourceUrl)),
      issues,
      index,
    );
    Object.keys(syllabus).forEach(key => {
      if (syllabus[key] === undefined) delete syllabus[key];
    });
    return Object.keys(syllabus).length ? syllabus : undefined;
  }

  function fnv1a(value) {
    let hash = 2166136261;
    for (let index = 0; index < value.length; index++) {
      hash ^= value.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }

  function derivedOutcomeId(entry) {
    if (entry.code) return entry.code;
    return 'custom-' + fnv1a(cleanWhitespace(entry.descriptor).toLowerCase());
  }

  function mergeSyllabus(first, second) {
    if (!first && !second) return undefined;
    return Object.assign({}, second || {}, first || {});
  }

  function parseOutcomeEntry(value, issues, index) {
    if (typeof value === 'string') {
      const text = stripEntryDecoration(value);
      if (!text || isNoiseLine(text)) return null;
      const leading = extractLeadingCode(text);
      return {
        code: leading ? leading.code : undefined,
        descriptor: limitedText(
          leading ? leading.rest : text,
          MAX_OUTCOME_DESCRIPTOR_LENGTH,
          issues,
          index,
          'descriptor',
        ),
        source: 'legacy',
      };
    }

    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      pushOutcomeIssue(
        issues,
        'error',
        'invalid_entry',
        'Each outcome must be text or a structured object.',
        { index: index },
      );
      return null;
    }

    const rawCode = cleanWhitespace(
      value.code != null
        ? value.code
        : (value.outcome_code != null ? value.outcome_code : value.outcomeCode),
    );
    const code = rawCode ? normaliseOutcomeCode(rawCode) : undefined;
    if (rawCode && !code) {
      pushOutcomeIssue(
        issues,
        'error',
        'invalid_code',
        'Outcome code “' + rawCode.slice(0, 80) + '” is not a supported NSW-style code.',
        { index: index },
      );
    }
    const descriptor = limitedText(
      value.descriptor != null
        ? value.descriptor
        : (value.description != null ? value.description : value.text),
      MAX_OUTCOME_DESCRIPTOR_LENGTH,
      issues,
      index,
      'descriptor',
    );
    if (!code && !descriptor) {
      pushOutcomeIssue(
        issues,
        'error',
        'missing_outcome',
        'Each outcome needs a valid code, a descriptor, or both.',
        { index: index },
      );
      return null;
    }

    const rawId = cleanWhitespace(value.id);
    let id;
    if (rawId) {
      if (rawId.length <= MAX_OUTCOME_ID_LENGTH && SAFE_ID_RE.test(rawId)) id = rawId;
      else {
        pushOutcomeIssue(
          issues,
          'warning',
          'invalid_id',
          'Outcome id was invalid and has been replaced with a stable derived id.',
          { index: index },
        );
      }
    }
    const storedSource =
      value.source === 'catalogue' || value.source === 'teacher' || value.source === 'legacy'
        ? value.source
        : 'teacher';
    return {
      id: id,
      code: code,
      descriptor: descriptor,
      syllabus: normaliseSyllabus(value, issues, index),
      source: storedSource,
    };
  }

  function flattenOutcomeEntries(raw, issues) {
    if (raw == null || raw === '') return [];
    const values = Array.isArray(raw) ? raw : [raw];
    if (!Array.isArray(raw) && typeof raw !== 'string' && (typeof raw !== 'object' || !raw)) {
      pushOutcomeIssue(
        issues,
        'error',
        'invalid_container',
        'Outcomes must be an array, a structured outcome, or pasted text.',
      );
      return [];
    }
    const flattened = [];
    values.forEach((value, index) => {
      if (typeof value === 'string') {
        splitOutcomeText(value).forEach(entry => flattened.push(entry));
      } else if (value && typeof value === 'object' && !Array.isArray(value)) {
        flattened.push(value);
      } else {
        pushOutcomeIssue(
          issues,
          'error',
          'invalid_entry',
          'Outcome ' + (index + 1) + ' must be text or a structured object.',
          { index: index },
        );
      }
    });
    return flattened;
  }

  function inferOutcomeCourseFamily(codeValue) {
    const code = normaliseOutcomeCode(codeValue);
    if (!code) return null;
    if (/^(?:MA[A-Z0-9.]*-|MST-)/.test(code)) return 'Mathematics';
    if (/^EN[A-Z0-9.]*-/.test(code)) return 'English';
    if (/^SC[A-Z0-9.]*-/.test(code)) return 'Science';
    if (/^(?:PD[A-Z0-9.]*-|HMS-)/.test(code)) return 'PDHPE';
    return null;
  }

  function inferCourseFamily(courseValue) {
    const course = cleanWhitespace(courseValue).toLowerCase();
    if (!course) return null;
    if (/\b(?:pdhpe|health and movement science|community and family studies)\b/.test(course)) return 'PDHPE';
    if (/\b(?:mathematics|maths)\b/.test(course)) return 'Mathematics';
    if (/\benglish\b/.test(course)) return 'English';
    if (/\b(?:science|biology|chemistry|physics|earth and environmental science)\b/.test(course)) return 'Science';
    if (/\b(?:history|geography|economics|business studies|legal studies)\b/.test(course)) return 'HSIE';
    if (/\b(?:visual arts|music|drama|dance)\b/.test(course)) return 'Creative Arts';
    return null;
  }

  function cleanCatalogueEntry(resolved, expectedCode, issues, index) {
    if (!resolved || typeof resolved !== 'object' || Array.isArray(resolved)) return null;
    const code = normaliseOutcomeCode(resolved.code);
    if (!code || code !== expectedCode) {
      pushOutcomeIssue(
        issues,
        'warning',
        'catalogue_code_mismatch',
        'Catalogue result for ' + expectedCode + ' returned a different or invalid code and was ignored.',
        { index: index },
      );
      return null;
    }
    const descriptor = cleanWhitespace(resolved.descriptor).slice(0, MAX_OUTCOME_DESCRIPTOR_LENGTH);
    if (!descriptor) {
      pushOutcomeIssue(
        issues,
        'warning',
        'catalogue_error',
        'Catalogue result for ' + expectedCode + ' did not include a descriptor.',
        { index: index },
      );
      return null;
    }
    const syllabus = normaliseSyllabus({ syllabus: resolved.syllabus || {} }, issues, index);
    return {
      id: cleanWhitespace(resolved.id),
      code: code,
      descriptor: descriptor,
      syllabus: syllabus,
      courses: Array.isArray(resolved.courses)
        ? resolved.courses.map(cleanWhitespace).filter(Boolean)
        : [],
    };
  }

  function normaliseCourseName(value) {
    return cleanWhitespace(value)
      .toLowerCase()
      .replace(/^(?:hsc|preliminary|year\s+\d{1,2})\s+/, '');
  }

  function courseMismatch(expectedCourse, expectedFamily, outcome, resolved, matcher) {
    const expectedLabel = expectedCourse || expectedFamily || 'the selected course';
    if (typeof matcher === 'function') {
      const verdict = matcher({
        expectedCourse: expectedCourse,
        expectedFamily: expectedFamily,
        outcome: outcome,
        resolved: resolved,
      });
      if (typeof verdict === 'boolean') {
        return verdict ? null : 'Outcome ' + outcome.id + ' does not match ' + expectedLabel + '.';
      }
      if (verdict && verdict.matches === false) {
        return verdict.reason || ('Outcome ' + outcome.id + ' does not match ' + expectedLabel + '.');
      }
      if (verdict && verdict.matches === true) return null;
    }

    if (expectedCourse && resolved && resolved.courses && resolved.courses.length) {
      const expected = normaliseCourseName(expectedCourse);
      const matches = resolved.courses.some(course => normaliseCourseName(course) === expected);
      return matches
        ? null
        : 'Outcome ' + outcome.id + ' belongs to ' + resolved.courses.join(', ') + ', not ' + expectedCourse + '.';
    }
    const outcomeFamily =
      inferOutcomeCourseFamily(outcome.code) ||
      inferCourseFamily(outcome.syllabus && outcome.syllabus.course);
    if (expectedFamily && outcomeFamily && expectedFamily !== outcomeFamily) {
      return 'Outcome ' + outcome.id + ' appears to be ' + outcomeFamily +
        ', but the selected course is ' + expectedLabel + '.';
    }
    return null;
  }

  function normaliseTaskOutcomes(raw, options) {
    const opts = options || {};
    const issues = [];
    const requestedMax = Number.isFinite(opts.maxOutcomes) ? Math.floor(opts.maxOutcomes) : MAX_TASK_OUTCOMES;
    const maxOutcomes = Math.max(1, Math.min(50, requestedMax));
    const flattened = flattenOutcomeEntries(raw, issues);
    const outcomes = [];
    const seen = new Map();
    const seenIds = new Map();
    const resolvedByIndex = new Map();
    const expectedCourse = cleanWhitespace(opts.expectedCourse);
    const expectedFamily =
      opts.expectedCourseFamily != null
        ? opts.expectedCourseFamily
        : inferCourseFamily(expectedCourse);

    flattened.forEach((value, index) => {
      const parsed = parseOutcomeEntry(value, issues, index);
      if (!parsed) return;

      let resolved = null;
      if (parsed.code && typeof opts.catalogueResolver === 'function') {
        try {
          resolved = cleanCatalogueEntry(
            opts.catalogueResolver(parsed.code),
            parsed.code,
            issues,
            index,
          );
        } catch (_error) {
          pushOutcomeIssue(
            issues,
            'warning',
            'catalogue_error',
            'The outcome catalogue could not resolve ' + parsed.code + '.',
            { index: index },
          );
        }
      }
      if (resolved) {
        if (
          parsed.descriptor &&
          cleanWhitespace(parsed.descriptor).toLowerCase() !== resolved.descriptor.toLowerCase()
        ) {
          pushOutcomeIssue(
            issues,
            'warning',
            'catalogue_descriptor_replaced',
            'The supplied descriptor for ' + parsed.code + ' was replaced by the catalogue descriptor.',
            { index: index },
          );
        }
        parsed.id = resolved.id || parsed.id;
        parsed.descriptor = resolved.descriptor;
        parsed.syllabus = mergeSyllabus(resolved.syllabus, parsed.syllabus);
        parsed.source = 'catalogue';
      }

      let id =
        parsed.id &&
        parsed.id.length <= MAX_OUTCOME_ID_LENGTH &&
        SAFE_ID_RE.test(parsed.id)
          ? parsed.id
          : derivedOutcomeId(parsed);
      const outcome = {
        id: id,
        source: parsed.source,
      };
      if (parsed.code) outcome.code = parsed.code;
      if (parsed.descriptor) outcome.descriptor = parsed.descriptor;
      if (parsed.syllabus) outcome.syllabus = parsed.syllabus;

      const key = outcome.code
        ? 'code:' + outcome.code
        : 'descriptor:' + cleanWhitespace(outcome.descriptor).toLowerCase();
      const existingIndex = seen.get(key);
      if (existingIndex !== undefined) {
        const existing = outcomes[existingIndex];
        pushOutcomeIssue(
          issues,
          'warning',
          'duplicate_outcome',
          'Duplicate outcome ' + (outcome.code || outcome.id) + ' was merged.',
          { index: index, outcome_id: existing.id },
        );
        if (!existing.descriptor && outcome.descriptor) {
          existing.descriptor = outcome.descriptor;
          existing.source = outcome.source;
        } else if (
          existing.descriptor &&
          outcome.descriptor &&
          cleanWhitespace(existing.descriptor).toLowerCase() !==
            cleanWhitespace(outcome.descriptor).toLowerCase()
        ) {
          pushOutcomeIssue(
            issues,
            'warning',
            'conflicting_descriptor',
            'Duplicate outcome ' + (outcome.code || outcome.id) +
              ' had conflicting descriptors; the first was kept.',
            { index: index, outcome_id: existing.id },
          );
        }
        existing.syllabus = mergeSyllabus(existing.syllabus, outcome.syllabus);
        if (resolved) resolvedByIndex.set(existingIndex, resolved);
        return;
      }

      const idOwner = seenIds.get(id.toLowerCase());
      if (idOwner && idOwner !== key) {
        pushOutcomeIssue(
          issues,
          'warning',
          'invalid_id',
          'Outcome id “' + id + '” was already in use and has been replaced with a stable derived id.',
          { index: index },
        );
        id = derivedOutcomeId(parsed);
        outcome.id = id;
      }
      seen.set(key, outcomes.length);
      seenIds.set(outcome.id.toLowerCase(), key);
      outcomes.push(outcome);
      resolvedByIndex.set(outcomes.length - 1, resolved);
    });

    let truncated = false;
    if (outcomes.length > maxOutcomes) {
      truncated = true;
      pushOutcomeIssue(
        issues,
        'error',
        'too_many_outcomes',
        'A task can have at most ' + maxOutcomes + ' outcomes.',
      );
      outcomes.splice(maxOutcomes);
    }

    outcomes.forEach((outcome, index) => {
      if (outcome.descriptor) return;
      pushOutcomeIssue(
        issues,
        opts.requireDescriptors ? 'error' : 'warning',
        'descriptor_required',
        'Outcome ' + (outcome.code || outcome.id) +
          ' has no descriptor. Do not ask a feedback model to infer meaning from a bare code.',
        { index: index, outcome_id: outcome.id },
      );
    });

    if (expectedCourse || expectedFamily) {
      outcomes.forEach((outcome, index) => {
        const mismatch = courseMismatch(
          expectedCourse,
          expectedFamily,
          outcome,
          resolvedByIndex.get(index) || null,
          opts.courseMatcher,
        );
        if (mismatch) {
          pushOutcomeIssue(
            issues,
            opts.courseMismatchSeverity || 'warning',
            'course_mismatch',
            mismatch,
            { index: index, outcome_id: outcome.id },
          );
        }
      });
    }

    return {
      ok: !issues.some(item => item.severity === 'error'),
      outcomes: outcomes,
      issues: issues,
      truncated: truncated,
    };
  }

  function validateTaskOutcomes(raw, options) {
    const opts = Object.assign({}, options || {});
    if (opts.requireDescriptors == null) opts.requireDescriptors = true;
    return normaliseTaskOutcomes(raw, opts);
  }

  function formatOutcomeEntry(outcome) {
    // A colon is deliberately unambiguous: dash-separated NSW codes can have
    // several segments, and some descriptors begin with an uppercase acronym.
    if (outcome.code && outcome.descriptor) return outcome.code + ': ' + outcome.descriptor;
    return outcome.code || outcome.descriptor || '';
  }

  function normaliseOutcomesInput(raw) {
    return normaliseTaskOutcomes(raw).outcomes.map(formatOutcomeEntry);
  }

  function taskOutcomesToArray(raw, options) {
    return normaliseTaskOutcomes(raw, options).outcomes.map(outcome =>
      JSON.parse(JSON.stringify(outcome)),
    );
  }

  function serialiseTaskOutcomes(raw, options) {
    return JSON.stringify(taskOutcomesToArray(raw, options));
  }

  function deserialiseTaskOutcomes(raw, options) {
    if (typeof raw !== 'string') return normaliseTaskOutcomes(raw, options);
    try {
      return normaliseTaskOutcomes(JSON.parse(raw), options);
    } catch (_error) {
      return normaliseTaskOutcomes(raw, options);
    }
  }

  function roundTripTaskOutcomes(raw, options) {
    return deserialiseTaskOutcomes(serialiseTaskOutcomes(raw, options), options).outcomes;
  }

  function formatTaskOutcomesForTextarea(raw, options) {
    return normaliseTaskOutcomes(raw, options).outcomes.map(formatOutcomeEntry).join('\n');
  }

  function defaultEscape(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function syllabusLabel(syllabus) {
    if (!syllabus) return '';
    const title = syllabus.title || syllabus.id || syllabus.course || '';
    const version = syllabus.version || (syllabus.year ? String(syllabus.year) : '');
    const stage = syllabus.stage ? 'Stage ' + syllabus.stage : '';
    return [title, version, stage].filter(Boolean).join(' · ');
  }

  function renderTaskOutcomes(outcomes, escapeFn, options) {
    const escape = typeof escapeFn === 'function' ? escapeFn : defaultEscape;
    const opts = Object.assign({}, options || {}, { requireDescriptors: false });
    const parsed = normaliseTaskOutcomes(outcomes, opts).outcomes;
    if (!parsed.length) return '';
    let html = '<div class="outcome-grid">';
    parsed.forEach(outcome => {
      html += '<div class="outcome-row">';
      if (outcome.code) {
        html += '<span class="outcome-code">' + escape(outcome.code) + '</span>';
      } else {
        html += '<span class="outcome-code outcome-code-empty">—</span>';
      }
      html += '<span class="outcome-desc' +
        (outcome.descriptor ? '' : ' outcome-desc-missing') + '">' +
        escape(
          outcome.descriptor ||
          'Descriptor required before this outcome can guide feedback.',
        );
      const meta = syllabusLabel(outcome.syllabus);
      if (meta) {
        html += ' <small class="outcome-meta">(' + escape(meta) + ')</small>';
      }
      if (outcome.syllabus && outcome.syllabus.source_url) {
        html += ' <a class="outcome-source" href="' +
          escape(outcome.syllabus.source_url) +
          '" target="_blank" rel="noopener noreferrer">Syllabus source</a>';
      }
      html += '</span>';
      html += '</div>';
    });
    html += '</div>';
    return html;
  }

  // Section-heading detector for already-split lines.
  function sectionHeadingMatch(line) {
    return line.match(/^((?:Section|Part|Step|Stage)\s+(?:\d+|[A-Z]))\s*[:.\-–—]?\s*(.*)$/i);
  }

  function bulletMatch(line) {
    return line.match(/^\s*[-*•]\s+(.+)$/);
  }

  // Inline formatting: bold (**text**). Input is RAW text — we escape first,
  // then convert the (still-literal) ** markers into <strong>. Safe because the
  // escape step has already neutralised any real HTML. Most teacher/AI-authored
  // tasks carry no markdown, so this is a no-op for them.
  function inlineFormat(raw, escapeFn) {
    let s = escapeFn(String(raw == null ? '' : raw));
    s = s.replace(/\*\*(?=\S)(.+?)\*\*/g, '<strong>$1</strong>');
    return s;
  }

  // A short label followed by ": " and a description, e.g.
  // "Executive Summary: Briefly outline ...". The label char class excludes
  // sentence punctuation (. , ; !) so ordinary prose with a mid-sentence colon
  // won't match. Returns { label, desc } or null.
  function labelDescMatch(line) {
    const m = String(line).match(/^([A-Z][A-Za-z0-9 &/'’-]{1,44}?):\s+(\S.*)$/);
    if (!m) return null;
    const label = m[1].trim();
    if (label.split(/\s+/).length > 6) return null;   // labels are short phrases
    return { label, desc: m[2].trim() };
  }

  // Standalone heading line: either a short colon-terminated line
  // ("Instructions:") or a short, title-cased line that introduces a body
  // ("Report Requirements"). Never a full sentence.
  function genericHeadingMatch(line, hasBody) {
    const t = String(line).trim();
    const words = t.split(/\s+/).filter(Boolean);
    if (/:$/.test(t)) {
      return t.length <= 42 && words.length <= 6;
    }
    if (hasBody && t.indexOf(':') === -1 && !/[.!?:,;]$/.test(t) && t.length <= 46 && words.length <= 7) {
      const caps = words.filter(w => /^[A-Z0-9]/.test(w)).length;
      return caps >= Math.ceil(words.length * 0.6);   // title-ish
    }
    return false;
  }

  function renderTaskDescription(text, escapeFn) {
    if (!text) return '';
    // Strip a redundant leading heading like "Task Description" / "Description"
    // that some teachers paste at the top — we already render a label above.
    let prepared = String(text).replace(
      /^\s*(?:task\s+description|task\s+brief|description|task)\s*:?\s*(?:\n+|$)/i,
      ''
    );
    // Ensure section markers start on their own line, so blob-pasted
    // descriptions like "...three sections: Section 1: ... Section 2: ..."
    // get visible structure.
    prepared = prepared.replace(SECTION_MARKER_RE, (m, pre, marker) => {
      const punct = m.slice((pre + marker).length);
      return '\n\n' + marker + punct;
    });
    // Collapse 3+ newlines to 2 (paragraph break).
    prepared = prepared.replace(/\n{3,}/g, '\n\n');

    const paragraphs = prepared.split(/\n{2,}/);
    let html = '<div class="task-desc">';
    paragraphs.forEach(block => {
      const lines = block.split('\n').map(l => l.trim()).filter(l => l.length > 0);
      if (lines.length === 0) return;

      // If consecutive lines all look like bullets, render as a list.
      const allBullets = lines.every(l => bulletMatch(l));
      if (allBullets) {
        html += '<ul class="task-desc-list">';
        lines.forEach(l => {
          const bm = bulletMatch(l);
          html += '<li>' + inlineFormat(bm[1].trim(), escapeFn) + '</li>';
        });
        html += '</ul>';
        return;
      }

      // If first line is a section heading, render heading + (optional) body.
      const headMatch = sectionHeadingMatch(lines[0]);
      if (headMatch) {
        const marker = headMatch[1];
        const rest = headMatch[2] ? headMatch[2].trim() : '';
        // Try to extract a short subtitle (first sentence) — only if it's
        // genuinely short. Otherwise the source probably glued heading and
        // body together, so we just bold the marker inline and keep the
        // whole line as a paragraph.
        const subtitleSeparator = rest.match(/^(.+?)[.!?]\s+(.*)$/);
        const hasShortSubtitle = subtitleSeparator && subtitleSeparator[1].length <= 40;
        if (rest && hasShortSubtitle) {
          const subtitle = subtitleSeparator[1].trim();
          const body = (subtitleSeparator[2] || '').trim();
          html += '<h4 class="task-desc-h"><span class="task-desc-h-marker">' + escapeFn(marker) + ':</span> ' + escapeFn(subtitle) + '</h4>';
          const remainingLines = (body ? [body] : []).concat(lines.slice(1));
          if (remainingLines.length > 0) {
            html += renderParagraphBody(remainingLines, escapeFn);
          }
        } else if (rest) {
          // Marker glued to body — bold the marker, keep the rest as paragraph.
          html += '<p class="task-desc-p"><strong class="task-desc-h-marker">' + escapeFn(marker) + ':</strong> ' + escapeFn(rest) + '</p>';
          if (lines.length > 1) {
            html += renderParagraphBody(lines.slice(1), escapeFn);
          }
        } else {
          // Heading line with no inline body.
          html += '<h4 class="task-desc-h"><span class="task-desc-h-marker">' + escapeFn(marker) + ':</span></h4>';
          if (lines.length > 1) {
            html += renderParagraphBody(lines.slice(1), escapeFn);
          }
        }
        return;
      }

      html += renderParagraphBody(lines, escapeFn);
    });
    html += '</div>';
    return html;
  }

  // Renders a sequence of lines, classifying each as a heading, a
  // "Label: description" item, a bullet, or plain prose. Consecutive plain
  // lines are joined (soft-wrap); anything structural breaks the paragraph so
  // a description never reads as "one big paragraph".
  function renderParagraphBody(lines, escapeFn) {
    let html = '';
    let buffer = [];
    let bullets = [];

    function flushBuffer() {
      if (buffer.length === 0) return;
      html += '<p class="task-desc-p">' + inlineFormat(buffer.join(' ').trim(), escapeFn) + '</p>';
      buffer = [];
    }
    function flushBullets() {
      if (bullets.length === 0) return;
      html += '<ul class="task-desc-list">';
      bullets.forEach(b => { html += '<li>' + inlineFormat(b, escapeFn) + '</li>'; });
      html += '</ul>';
      bullets = [];
    }

    lines.forEach((l, idx) => {
      const bm = bulletMatch(l);
      if (bm) {
        flushBuffer();
        bullets.push(bm[1].trim());
        return;
      }
      const hasBody = idx < lines.length - 1;
      if (genericHeadingMatch(l, hasBody)) {
        flushBuffer();
        flushBullets();
        html += '<h4 class="task-desc-h">' + inlineFormat(String(l).replace(/:\s*$/, '').trim(), escapeFn) + '</h4>';
        return;
      }
      const ld = labelDescMatch(l);
      if (ld) {
        flushBuffer();
        flushBullets();
        html += '<p class="task-desc-p task-desc-item"><strong>' + escapeFn(ld.label) + ':</strong> ' + inlineFormat(ld.desc, escapeFn) + '</p>';
        return;
      }
      flushBullets();
      buffer.push(l);
    });
    flushBuffer();
    flushBullets();
    return html;
  }

  window.renderTaskDescription = renderTaskDescription;
  window.renderTaskOutcomes = renderTaskOutcomes;
  window.normaliseOutcomesInput = normaliseOutcomesInput;
  window.normaliseTaskOutcomes = normaliseTaskOutcomes;
  window.validateTaskOutcomes = validateTaskOutcomes;
  window.serialiseTaskOutcomes = serialiseTaskOutcomes;
  window.deserialiseTaskOutcomes = deserialiseTaskOutcomes;
  window.formatTaskOutcomesForTextarea = formatTaskOutcomesForTextarea;
  window.TaskOutcomes = {
    MAX_TASK_OUTCOMES: MAX_TASK_OUTCOMES,
    normaliseOutcomeCode: normaliseOutcomeCode,
    isOutcomeCode: isOutcomeCode,
    splitText: splitOutcomeText,
    normalise: normaliseTaskOutcomes,
    validate: validateTaskOutcomes,
    toArray: taskOutcomesToArray,
    serialise: serialiseTaskOutcomes,
    deserialise: deserialiseTaskOutcomes,
    roundTrip: roundTripTaskOutcomes,
    formatForTextarea: formatTaskOutcomesForTextarea,
    render: renderTaskOutcomes,
    inferCourseFamily: inferCourseFamily,
    inferOutcomeCourseFamily: inferOutcomeCourseFamily,
  };
})();
