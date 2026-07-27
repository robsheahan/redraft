(function (global) {
  'use strict';

  function cleanId(value) {
    return typeof value === 'string' ? value.trim() : '';
  }

  function unique(values) {
    return Array.from(new Set(values.filter(Boolean)));
  }

  function issue(severity, code, message, extra) {
    return Object.assign({ severity: severity, code: code, message: message }, extra || {});
  }

  function outcomeLabel(outcome) {
    return cleanId(outcome && outcome.code)
      || cleanId(outcome && outcome.descriptor)
      || cleanId(outcome && outcome.id)
      || 'Unnamed outcome';
  }

  function mappedIds(unit, allOutcomeIds) {
    if (!unit || !Object.prototype.hasOwnProperty.call(unit, 'outcome_ids')) {
      return allOutcomeIds.slice();
    }
    return Array.isArray(unit.outcome_ids)
      ? unique(unit.outcome_ids.map(cleanId))
      : [];
  }

  function generatedCoverage(structured) {
    var generation = structured && structured.generation;
    return generation && Array.isArray(generation.outcome_coverage)
      ? generation.outcome_coverage
      : [];
  }

  function generatedCriteria(structured) {
    return structured && structured.format === 'criterion' && Array.isArray(structured.criteria)
      ? structured.criteria
      : [];
  }

  function unitLabel(unit, index, kind) {
    var fallback = kind === 'part' ? 'Part ' + (index + 1) : 'Question ' + (index + 1);
    return cleanId(unit && unit.label) || fallback;
  }

  /**
   * Deterministic publication alignment checks. This does not pretend to make
   * a semantic syllabus judgement for manually pasted criteria; it reports
   * where alignment is explicit, missing, unresolved or still unverified.
   */
  function evaluate(options) {
    var opts = options || {};
    var outcomes = Array.isArray(opts.outcomes) ? opts.outcomes.filter(Boolean) : [];
    var outcomeIds = unique(outcomes.map(function (outcome) { return cleanId(outcome.id); }));
    var outcomesById = new Map();
    outcomes.forEach(function (outcome) {
      var id = cleanId(outcome.id);
      if (id) outcomesById.set(id, outcome);
    });
    var issues = [];

    outcomes.forEach(function (outcome) {
      if (!cleanId(outcome.id)) {
        issues.push(issue('error', 'outcome_missing_id', 'A selected outcome is missing its stable ID.'));
      }
      if (!cleanId(outcome.descriptor)) {
        issues.push(issue(
          'error',
          'outcome_missing_descriptor',
          outcomeLabel(outcome) + ' needs its full descriptor before publishing.',
          { outcome_id: cleanId(outcome.id) || null },
        ));
      }
    });

    if (outcomes.length > 8) {
      issues.push(issue(
        'warning',
        'too_many_broad_outcomes',
        'This task selects ' + outcomes.length + ' outcomes. Check that each one can genuinely be demonstrated in the submitted work.',
      ));
    }

    var unitKind = Array.isArray(opts.parts) && opts.parts.length ? 'part' : 'question';
    var units = unitKind === 'part'
      ? opts.parts
      : (Array.isArray(opts.questions) && opts.questions.length ? opts.questions : []);
    var mappedCounts = new Map(outcomeIds.map(function (id) { return [id, 0]; }));

    units.forEach(function (unit, index) {
      var label = unitLabel(unit, index, unitKind);
      var ids = mappedIds(unit, outcomeIds);
      ids.forEach(function (id) {
        if (!outcomesById.has(id)) {
          issues.push(issue(
            'error',
            'unknown_outcome_mapping',
            label + ' references an outcome that is no longer selected.',
            { unit_id: cleanId(unit && unit.id) || null, outcome_id: id },
          ));
          return;
        }
        mappedCounts.set(id, (mappedCounts.get(id) || 0) + 1);
      });

      inspectCriteriaAlignment({
        structured: unit && unit.criteria_structured,
        criteriaText: unit && unit.criteria_text,
        mappedOutcomeIds: ids,
        outcomesById: outcomesById,
        label: label,
        unitId: cleanId(unit && unit.id) || null,
        issues: issues,
      });
    });

    if (units.length) {
      outcomes.forEach(function (outcome) {
        var id = cleanId(outcome.id);
        if (id && (mappedCounts.get(id) || 0) === 0) {
          issues.push(issue(
            'warning',
            'outcome_not_mapped',
            outcomeLabel(outcome) + ' is not mapped to any ' + unitKind + '.',
            { outcome_id: id },
          ));
        }
      });
      if (units.length > 1 && outcomes.length > 3) {
        var appliedEverywhere = outcomes.filter(function (outcome) {
          return (mappedCounts.get(cleanId(outcome.id)) || 0) === units.length;
        });
        if (appliedEverywhere.length > 3) {
          issues.push(issue(
            'warning',
            'outcomes_mapped_too_broadly',
            appliedEverywhere.length + ' outcomes are mapped to every ' + unitKind + '. Narrow the mapping if different sections assess different capabilities.',
          ));
        }
      }
    } else {
      inspectCriteriaAlignment({
        structured: opts.criteria_structured,
        criteriaText: opts.criteria_text,
        mappedOutcomeIds: outcomeIds,
        outcomesById: outcomesById,
        label: 'Task',
        unitId: null,
        issues: issues,
      });
    }

    return {
      ok: !issues.some(function (item) { return item.severity === 'error'; }),
      issues: issues,
      summary: {
        outcome_count: outcomes.length,
        unit_count: units.length || 1,
        error_count: issues.filter(function (item) { return item.severity === 'error'; }).length,
        warning_count: issues.filter(function (item) { return item.severity === 'warning'; }).length,
      },
    };
  }

  function presentation(result) {
    var checked = result || { issues: [], summary: {} };
    var summary = checked.summary || {};
    var errors = Array.isArray(checked.issues)
      ? checked.issues.filter(function (item) { return item.severity === 'error'; })
      : [];
    var warnings = Array.isArray(checked.issues)
      ? checked.issues.filter(function (item) { return item.severity === 'warning'; })
      : [];
    var outcomeCount = Number(summary.outcome_count) || 0;
    var unitCount = Number(summary.unit_count) || 0;
    var tone = errors.length ? 'error' : (warnings.length ? 'warning' : 'ready');
    var status = errors.length
      ? errors.length + ' blocking ' + (errors.length === 1 ? 'issue' : 'issues')
      : (warnings.length
          ? warnings.length + ' ' + (warnings.length === 1 ? 'warning' : 'warnings') + ' to review'
          : 'Ready to publish');
    return {
      tone: tone,
      title: 'Alignment check',
      status: status,
      counts: outcomeCount + ' ' + (outcomeCount === 1 ? 'outcome' : 'outcomes')
        + ' · ' + unitCount + ' assessed ' + (unitCount === 1 ? 'section' : 'sections'),
      errors: errors,
      warnings: warnings,
    };
  }

  function messageFor(result, actionLabel) {
    var model = presentation(result);
    var action = cleanId(actionLabel) || 'Continue';
    var issues = model.errors.length ? model.errors : model.warnings;
    var lead = model.errors.length
      ? action + ' is blocked until these alignment issues are fixed:'
      : action + ' with these alignment warnings?';
    var lines = issues.slice(0, 8).map(function (item) {
      return '• ' + item.message;
    });
    if (issues.length > lines.length) {
      lines.push('• ' + (issues.length - lines.length) + ' more issue'
        + (issues.length - lines.length === 1 ? '' : 's'));
    }
    if (!model.errors.length) {
      lines.push('', 'Choose OK to continue, or Cancel to go back without publishing or saving.');
    }
    return [lead, '', lines.join('\n')].join('\n');
  }

  function renderSummary(mount, result) {
    if (!mount || !mount.ownerDocument) return;
    var model = presentation(result);
    var document = mount.ownerDocument;
    mount.hidden = false;
    mount.className = 'authoring-alignment-summary is-' + model.tone;
    while (mount.firstChild) mount.removeChild(mount.firstChild);

    var heading = document.createElement('div');
    heading.className = 'authoring-alignment-heading';
    var title = document.createElement('strong');
    title.textContent = model.title + ': ' + model.status;
    var counts = document.createElement('span');
    counts.textContent = model.counts;
    heading.appendChild(title);
    heading.appendChild(counts);
    mount.appendChild(heading);

    var issues = model.errors.concat(model.warnings);
    if (issues.length) {
      var list = document.createElement('ul');
      issues.slice(0, 3).forEach(function (item) {
        var row = document.createElement('li');
        row.textContent = item.message;
        list.appendChild(row);
      });
      if (issues.length > 3) {
        var remainder = document.createElement('li');
        remainder.textContent = '+' + (issues.length - 3) + ' more to review before publishing';
        list.appendChild(remainder);
      }
      mount.appendChild(list);
    }
  }

  function inspectCriteriaAlignment(context) {
    var structured = context.structured;
    var criteria = generatedCriteria(structured);
    var coverage = generatedCoverage(structured);
    var mapped = new Set(context.mappedOutcomeIds || []);

    coverage.forEach(function (entry) {
      if (!entry || !mapped.has(cleanId(entry.outcome_id))) return;
      var outcome = context.outcomesById.get(cleanId(entry.outcome_id));
      if (entry.status === 'unresolved') {
        context.issues.push(issue(
          'error',
          'outcome_unresolved_in_criteria',
          context.label + ': ' + outcomeLabel(outcome) + ' has no descriptor, so criteria alignment cannot be trusted.',
          { unit_id: context.unitId, outcome_id: cleanId(entry.outcome_id) },
        ));
      } else if (entry.status === 'not_aligned') {
        context.issues.push(issue(
          'warning',
          'outcome_not_activated',
          context.label + ': ' + outcomeLabel(outcome) + ' is selected but is not activated by any generated criterion.',
          { unit_id: context.unitId, outcome_id: cleanId(entry.outcome_id) },
        ));
      }
    });

    if (mapped.size && criteria.length) {
      criteria.forEach(function (criterion, index) {
        var refs = Array.isArray(criterion && criterion.outcome_references)
          ? criterion.outcome_references.filter(function (id) { return mapped.has(cleanId(id)); })
          : [];
        if (!refs.length) {
          context.issues.push(issue(
            'warning',
            'criterion_without_outcome',
            context.label + ': ' + (cleanId(criterion && criterion.name) || 'Criterion ' + (index + 1)) + ' has no mapped outcome connection.',
            { unit_id: context.unitId, criterion_id: cleanId(criterion && criterion.id) || null },
          ));
        }
      });
    } else if (mapped.size && cleanId(context.criteriaText) && !criteria.length) {
      context.issues.push(issue(
        'warning',
        'manual_criteria_alignment_unverified',
        context.label + ': manually edited criteria are saved, but their outcome connections have not been verified.',
        { unit_id: context.unitId },
      ));
    }
  }

  global.AuthoringPreflight = {
    evaluate: evaluate,
    presentation: presentation,
    messageFor: messageFor,
    renderSummary: renderSummary,
  };
})(typeof window !== 'undefined' ? window : this);
