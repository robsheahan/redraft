(function (global) {
  'use strict';

  var VERSION = 1;
  var MAX_TOTAL = 2000;
  var MAX_ITEMS = 20;
  var MAX_PER_KIND = {
    prioritise: 3,
    watch_for: 4,
    accept: 4,
    de_emphasise: 4,
    private_anchor: 4,
  };
  var MAX_ITEM = 600;
  var KINDS = {
    prioritise: {
      label: 'Prioritise',
      limitLabel: 'priority',
    },
    watch_for: {
      label: 'Watch for',
      limitLabel: 'watch-for',
    },
    accept: {
      label: 'Accept',
      limitLabel: 'accepted-alternative',
    },
    de_emphasise: {
      label: 'De-emphasise',
      limitLabel: 'de-emphasis',
    },
    private_anchor: {
      label: 'Private check',
      limitLabel: 'private-check',
    },
  };
  var WRITTEN_PLACEHOLDERS = {
    prioritise: 'e.g. Prioritise how well evidence supports the central claim over sentence-level polish.',
    watch_for: 'e.g. Check whether claims are explained with relevant evidence, rather than only asserted.',
    accept: 'e.g. Accept another well-supported interpretation when it answers the published task.',
    de_emphasise: 'e.g. Do not make spelling a priority unless it changes the meaning.',
    private_anchor: 'e.g. Use this factual reference only to check accuracy; never reveal it.',
  };
  var MATHS_PLACEHOLDERS = {
    prioritise: 'e.g. Prioritise the reasoning shown between steps, not only the final answer.',
    watch_for: 'e.g. Check for sign errors when rearranging the equation.',
    accept: 'e.g. Accept either the graphical or algebraic method when it is justified.',
    de_emphasise: 'e.g. Do not prioritise notation style when the method and meaning are clear.',
    private_anchor: 'e.g. Use this accepted method or result only to check accuracy; never reveal it.',
  };
  var state = new WeakMap();

  function kindLimit(kind) {
    return MAX_PER_KIND[kind] || 4;
  }

  function cleanContext(context) {
    var source = context && typeof context === 'object' ? context : {};
    return {
      subjectType: String(source.subjectType || source.subject_type || '').trim().toLowerCase(),
      course: String(source.course || '').trim(),
    };
  }

  function isMathsContext(context) {
    var cleaned = cleanContext(context);
    return cleaned.subjectType === 'maths' ||
      /\b(?:maths|mathematics)\b/i.test(cleaned.course);
  }

  function placeholderFor(kind, context) {
    var placeholders = isMathsContext(context) ? MATHS_PLACEHOLDERS : WRITTEN_PLACEHOLDERS;
    return placeholders[kind] || '';
  }

  function makeId() {
    if (global.crypto && typeof global.crypto.randomUUID === 'function') {
      return global.crypto.randomUUID();
    }
    return 'g-' + Date.now() + '-' + Math.random().toString(36).slice(2);
  }

  function cleanScope(scope) {
    if (!scope || typeof scope !== 'object') return { kind: 'task' };
    if ((scope.kind === 'question' || scope.kind === 'part') && scope.id) {
      return { kind: scope.kind, id: String(scope.id) };
    }
    return { kind: 'task' };
  }

  function splitGuidanceText(value, maxParts) {
    var remaining = typeof value === 'string' ? value.trim() : '';
    var chunks = [];
    while (remaining && chunks.length < maxParts) {
      if (remaining.length <= MAX_ITEM) {
        chunks.push(remaining);
        break;
      }
      var windowText = remaining.slice(0, MAX_ITEM + 1);
      var cut = Math.max(
        windowText.lastIndexOf('\n'),
        windowText.lastIndexOf('. '),
        windowText.lastIndexOf('; '),
        windowText.lastIndexOf(' '),
      );
      if (cut < Math.floor(MAX_ITEM * 0.55)) cut = MAX_ITEM;
      else if (windowText.slice(cut, cut + 2) === '. ' || windowText.slice(cut, cut + 2) === '; ') cut += 1;
      var chunk = remaining.slice(0, cut).trim();
      if (chunk) chunks.push(chunk);
      remaining = remaining.slice(cut).trim();
    }
    return chunks;
  }

  function appendNormalisedItem(items, rawItem, maxParts) {
    var kind = KINDS[rawItem && rawItem.kind] ? rawItem.kind : null;
    var text = rawItem && typeof rawItem.text === 'string' ? rawItem.text.trim() : '';
    if (!kind || !text || items.length >= MAX_ITEMS) return;
    var available = Math.max(0, MAX_ITEMS - items.length);
    if (Number.isFinite(maxParts)) available = Math.min(available, Math.max(0, maxParts));
    if (!available) return;
    var chunks = splitGuidanceText(text, available);
    chunks.forEach(function (chunk, chunkIndex) {
      if (items.length >= MAX_ITEMS) return;
      var baseId = typeof rawItem.id === 'string' && rawItem.id.trim()
        ? rawItem.id.trim()
        : makeId();
      items.push({
        id: chunkIndex === 0 ? baseId : baseId + '-' + (chunkIndex + 1),
        kind: kind,
        scope: cleanScope(rawItem.scope),
        text: chunk,
      });
    });
  }

  function normalise(raw, legacyText) {
    var source = raw && typeof raw === 'object' && Array.isArray(raw.items)
      ? raw.items
      : [];
    var items = [];
    source.slice(0, MAX_ITEMS).forEach(function (item) {
      appendNormalisedItem(items, item);
    });
    if (!items.length && typeof legacyText === 'string' && legacyText.trim()) {
      appendNormalisedItem(items, {
        id: makeId(),
        kind: 'private_anchor',
        scope: { kind: 'task' },
        text: legacyText.trim().slice(0, MAX_TOTAL),
      }, kindLimit('private_anchor'));
    }
    return { version: VERSION, items: items };
  }

  function defaultScopes(scopes) {
    var out = [{ kind: 'task', label: 'Whole task' }];
    (Array.isArray(scopes) ? scopes : []).forEach(function (scope) {
      if (!scope || !scope.id || (scope.kind !== 'question' && scope.kind !== 'part')) return;
      out.push({
        kind: scope.kind,
        id: String(scope.id),
        label: String(scope.label || (scope.kind === 'part' ? 'Part' : 'Question')),
      });
    });
    return out;
  }

  function scopeKey(scope) {
    return scope && scope.kind !== 'task' ? scope.kind + ':' + scope.id : 'task';
  }

  function scopeFromKey(key) {
    if (key === 'task') return { kind: 'task' };
    var parts = String(key).split(':');
    return (parts[0] === 'question' || parts[0] === 'part') && parts[1]
      ? { kind: parts[0], id: parts.slice(1).join(':') }
      : { kind: 'task' };
  }

  function totalChars(items) {
    return items.reduce(function (sum, item) { return sum + (item.text || '').length; }, 0);
  }

  var NUMBER_WORDS = {
    one: '1',
    two: '2',
    three: '3',
    four: '4',
    five: '5',
    six: '6',
    seven: '7',
    eight: '8',
    nine: '9',
    ten: '10',
    eleven: '11',
    twelve: '12',
  };
  var DIRECT_OBLIGATION =
    /\b(?:must|shall|required|requires?|need(?:s)?\s+to|have\s+to|expected\s+to|should|ensure|make\s+sure)\b/i;
  var ACTION_OBLIGATION =
    /\b(?:include|cite|reference|quote|provide|use|apply|follow|write|present|structure|format|submit|draw|label)\b/i;
  var GUIDANCE_OBLIGATION =
    /\b(?:check|watch|look)\s+(?:for|that|whether)\b|\bprioriti[sz]e\b/i;
  var CHECKING_ONLY =
    /\b(?:only\s+(?:to|for)\s+check|for\s+checking|checking\s+anchor|never\s+(?:show|reveal|mention)|do\s+not\s+(?:show|reveal|mention)|must\s+not\s+become\s+a\s+hidden\s+requirement)\b/i;
  var EVIDENCE_SIGNAL =
    /\b(?:sources?|evidence|quotes?|quotations?|citations?|references?|statistics?|data|examples?|case\s+stud(?:y|ies)|bibliograph(?:y|ies))\b/gi;
  var METHOD_FORMAT_SIGNALS = [
    { key: 'substitution', pattern: /\bsubstitution\b/i },
    { key: 'elimination', pattern: /\belimination\b/i },
    { key: 'factorisation', pattern: /\bfactori[sz](?:ation|ing|e|ed)\b/i },
    { key: 'completing the square', pattern: /\bcomplet(?:e|ing)\s+the\s+square\b/i },
    { key: 'quadratic formula', pattern: /\bquadratic\s+formula\b/i },
    { key: 'graphical method', pattern: /\bgraphical\s+(?:method|approach)\b/i },
    { key: 'algebraic method', pattern: /\balgebraic\s+(?:method|approach)\b/i },
    { key: 'paragraph framework', pattern: /\b(?:PEEL|TEEL|PETAL)\b/i },
    { key: 'scientific method', pattern: /\bscientific\s+method\b/i },
    { key: 'essay', pattern: /\bessay\b/i },
    { key: 'report', pattern: /\breport\b/i },
    { key: 'speech', pattern: /\bspeech\b/i },
    { key: 'presentation', pattern: /\bpresentation\b/i },
    { key: 'table', pattern: /\btable\b/i },
    { key: 'diagram', pattern: /\bdiagram\b/i },
    { key: 'graph', pattern: /\bgraph\b/i },
    { key: 'paragraph', pattern: /\bparagraphs?\b/i },
    { key: 'dot points', pattern: /\b(?:dot|bullet)\s+points?\b/i },
    { key: 'introduction', pattern: /\bintroduction\b/i },
    { key: 'conclusion', pattern: /\bconclusion\b/i },
    { key: 'reference list', pattern: /\breference\s+list\b/i },
    { key: 'apa', pattern: /\bAPA\b/i },
    { key: 'harvard', pattern: /\bHarvard\b/i },
    { key: 'mla', pattern: /\bMLA\b/i },
    { key: 'first person', pattern: /\bfirst[- ]person\b/i },
    { key: 'third person', pattern: /\bthird[- ]person\b/i },
    { key: 'passive voice', pattern: /\bpassive\s+voice\b/i },
    { key: 'word count', pattern: /\bword\s+count\b/i },
  ];

  function normaliseComparable(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function normaliseCountQualifier(value) {
    var qualifier = normaliseComparable(value);
    if (/^(?:at least|minimum(?: of)?|no fewer than)$/.test(qualifier)) return 'minimum';
    if (/^(?:at most|maximum(?: of)?|no more than)$/.test(qualifier)) return 'maximum';
    if (qualifier === 'exactly') return 'exactly';
    return '';
  }

  function normaliseCountObject(value) {
    var object = normaliseComparable(value);
    if (/^pieces? of evidence$/.test(object)) return 'evidence';
    if (/^case stud(?:y|ies)$/.test(object)) return 'case study';
    return object
      .replace(/ies$/, 'y')
      .replace(/s$/, '');
  }

  function normaliseCountModifiers(value) {
    var ignored = { a: true, an: true, the: true, of: true, each: true, your: true, their: true };
    return normaliseComparable(value).split(' ')
      .filter(function (word) { return word && !ignored[word]; })
      .sort();
  }

  function countConstraints(value) {
    var text = String(value || '');
    var pattern =
      /\b(?:(at\s+least|minimum(?:\s+of)?|no\s+fewer\s+than|exactly|at\s+most|maximum(?:\s+of)?|no\s+more\s+than)\s+)?(\d{1,4}|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)(?:\s+|-)((?:[a-z][a-z-]*\s+){0,4}?)(pieces?\s+of\s+evidence|case\s+stud(?:y|ies)|sources?|evidence|examples?|quotes?|quotations?|citations?|references?|statistics?|paragraphs?|sentences?|reasons?|methods?|calculations?|words?)\b/gi;
    var constraints = [];
    var match;
    while ((match = pattern.exec(text))) {
      constraints.push({
        qualifier: normaliseCountQualifier(match[1]),
        quantity: NUMBER_WORDS[String(match[2]).toLowerCase()] || String(match[2]),
        modifiers: normaliseCountModifiers(match[3]),
        object: normaliseCountObject(match[4]),
      });
    }
    return constraints;
  }

  function evidenceSignals(value) {
    var signals = [];
    var match;
    EVIDENCE_SIGNAL.lastIndex = 0;
    while ((match = EVIDENCE_SIGNAL.exec(String(value || '')))) {
      var signal = normaliseComparable(match[0]);
      if (/^(?:source|reference|citation|bibliograph)/.test(signal)) signal = 'source';
      else if (/^(?:quote|quotation)/.test(signal)) signal = 'quote';
      else if (/^(?:statistic|data)/.test(signal)) signal = 'statistic';
      else if (/^(?:example|case study)/.test(signal)) signal = 'example';
      else signal = 'evidence';
      if (signals.indexOf(signal) === -1) signals.push(signal);
    }
    return signals;
  }

  function genericMethodSignals(value) {
    var text = normaliseComparable(value);
    var match = text.match(/\b(?:use|using|apply|follow)\s+(?:the\s+|an?\s+)?([a-z0-9-]+)(?:\s+([a-z0-9-]+))?/i);
    if (!match) return [];
    var ignored = {
      this: true,
      that: true,
      their: true,
      your: true,
      relevant: true,
      appropriate: true,
      supplied: true,
      student: true,
      response: true,
      answer: true,
      evidence: true,
      source: true,
      sources: true,
    };
    return [match[1], match[2]]
      .filter(function (word) { return word && !ignored[word]; })
      .slice(0, 2);
  }

  function methodFormatSignals(value) {
    var signals = METHOD_FORMAT_SIGNALS
      .filter(function (entry) { return entry.pattern.test(String(value || '')); })
      .map(function (entry) { return entry.key; });
    if (!signals.length) signals = genericMethodSignals(value);
    return signals;
  }

  function cleanVisibleContext(value) {
    var source = value && typeof value === 'object' ? value : {};
    var targets = source.targets && typeof source.targets === 'object'
      ? source.targets
      : {};
    return {
      instructions: String(source.instructions || source.question || source.taskText || ''),
      criteria: String(source.criteria || source.criteriaText || ''),
      canPromoteInstructions: source.canPromoteInstructions === true || targets.instructions === true,
      canPromoteCriteria: source.canPromoteCriteria === true || targets.criteria === true,
      instructionActionLabel: String(
        source.instructionActionLabel || source.instructionsLabel || 'Add to visible instructions',
      ),
      criteriaActionLabel: String(
        source.criteriaActionLabel || source.criteriaLabel || 'Add to visible criteria',
      ),
    };
  }

  function findingSupported(finding, visibleContext) {
    var visible = [visibleContext.instructions, visibleContext.criteria].filter(Boolean).join('\n');
    var normalVisible = normaliseComparable(visible);
    var normalRequirement = normaliseComparable(finding.text);
    if (!normalVisible) return false;
    if (normalRequirement.length >= 8 && normalVisible.indexOf(normalRequirement) !== -1) return true;

    if (finding.kind === 'count') {
      var visibleCounts = countConstraints(visible);
      return finding.constraints.every(function (wanted) {
        return visibleCounts.some(function (candidate) {
          return candidate.quantity === wanted.quantity
            && candidate.object === wanted.object
            && (!wanted.qualifier || candidate.qualifier === wanted.qualifier)
            && wanted.modifiers.every(function (modifier) {
              return candidate.modifiers.indexOf(modifier) !== -1;
            });
        });
      });
    }
    if (finding.kind === 'evidence') {
      var visibleEvidence = evidenceSignals(visible);
      var evidenceSupported = finding.signals.some(function (signal) {
        return visibleEvidence.indexOf(signal) !== -1;
      });
      var requiredMethods = Array.isArray(finding.methodSignals)
        ? finding.methodSignals
        : [];
      if (!evidenceSupported || !requiredMethods.length) return evidenceSupported;
      var visibleEvidenceMethods = methodFormatSignals(visible);
      return requiredMethods.some(function (signal) {
        return visibleEvidenceMethods.indexOf(signal) !== -1;
      });
    }
    if (finding.kind === 'method_or_format') {
      var visibleMethods = methodFormatSignals(visible);
      return finding.signals.some(function (signal) {
        return visibleMethods.indexOf(signal) !== -1;
      });
    }
    return false;
  }

  /**
   * Conservative authoring-time check for a student obligation hidden inside
   * private guidance. It intentionally does not try to judge ordinary feedback
   * priorities, accepted alternatives, checking-only anchors or de-emphasis.
   */
  function detectHiddenRequirement(text, visibleContext, itemKind) {
    var value = String(text || '').trim();
    if (!value || itemKind === 'accept' || itemKind === 'de_emphasise') return null;
    if (CHECKING_ONLY.test(value) && !/\bstudents?\s+must\b/i.test(value)) return null;

    var hasCue = DIRECT_OBLIGATION.test(value)
      || ACTION_OBLIGATION.test(value)
      || GUIDANCE_OBLIGATION.test(value);
    var constraints = countConstraints(value);
    var evidence = evidenceSignals(value);
    var methods = methodFormatSignals(value);
    var finding = null;
    if (constraints.length) {
      finding = {
        kind: 'count',
        text: value,
        constraints: constraints,
        signals: [],
        message: 'This may add a required count that students cannot see yet.',
      };
    } else if (hasCue && evidence.length) {
      finding = {
        kind: 'evidence',
        text: value,
        constraints: [],
        signals: evidence,
        methodSignals: methods,
        message: 'This may require evidence or sources that students cannot see yet.',
      };
    } else if (hasCue && methods.length) {
      finding = {
        kind: 'method_or_format',
        text: value,
        constraints: [],
        signals: methods,
        message: 'This may prescribe a method or format that students cannot see yet.',
      };
    } else if (
      (DIRECT_OBLIGATION.test(value) || GUIDANCE_OBLIGATION.test(value))
      && /\b(?:use|using|apply|follow|format|structure)\b/i.test(value)
    ) {
      finding = {
        kind: 'method_or_format',
        text: value,
        constraints: [],
        signals: genericMethodSignals(value),
        message: 'This may prescribe a method or format that students cannot see yet.',
      };
    }
    if (!finding) return null;
    return findingSupported(finding, cleanVisibleContext(visibleContext)) ? null : finding;
  }

  function injectStyles() {
    if (document.getElementById('feedbackGuidanceStyles')) return;
    var style = document.createElement('style');
    style.id = 'feedbackGuidanceStyles';
    style.textContent =
      '.fg-shell{border:1px solid #eadfd2;border-radius:12px;background:#fffdf9;padding:14px}' +
      '.fg-add{display:flex;flex-wrap:wrap;gap:7px;margin:10px 0 12px}' +
      '.fg-add button{border:1px solid #d8c9b8;background:#fff;color:#5b4636;border-radius:999px;padding:7px 11px;font:600 12px Inter,sans-serif;cursor:pointer}' +
      '.fg-add button:hover{border-color:#ed7615;color:#b84f08}.fg-add button:disabled{opacity:.45;cursor:not-allowed}' +
      '.fg-list{display:grid;gap:9px}.fg-empty{font-size:13px;color:#8a7867;padding:8px 2px}' +
      '.fg-item{border:1px solid #eadfd2;border-radius:10px;padding:10px;background:#fff}' +
      '.fg-item-head{display:flex;align-items:center;gap:8px;margin-bottom:7px}' +
      '.fg-kind{font-size:11px;font-weight:800;text-transform:uppercase;letter-spacing:.04em;color:#9a4b15}' +
      '.fg-scope{margin-left:auto;max-width:180px;border:1px solid #ddd0c1;border-radius:7px;padding:5px 7px;background:#fff;font:500 12px Inter,sans-serif}' +
      '.fg-remove{border:0;background:transparent;color:#9b8877;font-size:18px;line-height:1;cursor:pointer;padding:2px 4px}' +
      '.fg-text{width:100%;min-height:66px;resize:vertical;border:1px solid #ddd0c1;border-radius:8px;padding:9px 10px;font:400 13px/1.45 Inter,sans-serif;color:#2f2924}' +
      '.fg-requirement-warning{margin-top:8px;border:1px solid #f2bd72;background:#fff7e8;border-radius:8px;padding:9px 10px;color:#713b10;font-size:12px;line-height:1.4}' +
      '.fg-requirement-warning[hidden]{display:none}.fg-warning-copy{font-weight:650}' +
      '.fg-warning-help{margin-top:2px;color:#80522c}.fg-warning-actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:8px}' +
      '.fg-warning-actions button{border:1px solid #d68a32;background:#fff;color:#88440d;border-radius:7px;padding:5px 8px;font:700 11.5px Inter,sans-serif;cursor:pointer}' +
      '.fg-warning-actions button:hover{background:#fff0d6}' +
      '.fg-foot{display:flex;gap:12px;justify-content:space-between;align-items:flex-start;margin-top:10px;font-size:11.5px;color:#7f7064;line-height:1.45}' +
      '.fg-count.is-over{color:#b42318;font-weight:700}.fg-private{color:#8b5d32;font-size:11.5px;margin-top:6px}';
    document.head.appendChild(style);
  }

  function visibleContextForItem(current, item) {
    if (!current || !current.getVisibleContext) return cleanVisibleContext(null);
    try {
      return cleanVisibleContext(current.getVisibleContext(cleanScope(item.scope)));
    } catch (_err) {
      return cleanVisibleContext(null);
    }
  }

  function promoteRequirement(container, item, finding, target) {
    var current = state.get(container);
    if (!current || !current.onPromoteRequirement) return;
    var result;
    try {
      result = current.onPromoteRequirement({
        target: target,
        text: item.text.trim(),
        scope: cleanScope(item.scope),
        itemId: item.id,
        itemKind: item.kind,
        finding: finding.kind,
      });
    } catch (_err) {
      return;
    }
    if (result && typeof result.then === 'function') {
      result.then(function (promoted) {
        if (promoted !== false) refreshWarnings(container);
      });
    } else if (result !== false) {
      refreshWarnings(container);
    }
  }

  function updateItemWarning(container, row, item) {
    var current = state.get(container);
    if (!current || !row) return;
    var mount = row.querySelector('.fg-requirement-warning');
    if (!mount) return;
    var visibleContext = visibleContextForItem(current, item);
    var finding = detectHiddenRequirement(item.text, visibleContext, item.kind);
    mount.innerHTML = '';
    mount.hidden = !finding;
    if (!finding) return;

    var copy = document.createElement('div');
    copy.className = 'fg-warning-copy';
    copy.textContent = finding.message;
    mount.appendChild(copy);
    var help = document.createElement('div');
    help.className = 'fg-warning-help';
    help.textContent = 'Private guidance can prioritise visible requirements, but it cannot create one.';
    mount.appendChild(help);

    if (!current.onPromoteRequirement) return;
    var actions = document.createElement('div');
    actions.className = 'fg-warning-actions';
    if (visibleContext.canPromoteInstructions) {
      var instructionsButton = document.createElement('button');
      instructionsButton.type = 'button';
      instructionsButton.textContent = visibleContext.instructionActionLabel;
      instructionsButton.addEventListener('click', function () {
        promoteRequirement(container, item, finding, 'instructions');
      });
      actions.appendChild(instructionsButton);
    }
    if (visibleContext.canPromoteCriteria) {
      var criteriaButton = document.createElement('button');
      criteriaButton.type = 'button';
      criteriaButton.textContent = visibleContext.criteriaActionLabel;
      criteriaButton.addEventListener('click', function () {
        promoteRequirement(container, item, finding, 'criteria');
      });
      actions.appendChild(criteriaButton);
    }
    if (actions.children.length) mount.appendChild(actions);
  }

  function refreshWarnings(container) {
    var current = state.get(container);
    if (!current) return;
    var rows = container.querySelectorAll('.fg-item');
    current.guidance.items.forEach(function (item, index) {
      updateItemWarning(container, rows[index], item);
    });
  }

  function render(container) {
    var current = state.get(container);
    if (!current) return;
    var guidance = current.guidance;
    container.innerHTML = '';

    var shell = document.createElement('div');
    shell.className = 'fg-shell';

    var add = document.createElement('div');
    add.className = 'fg-add';
    Object.keys(KINDS).forEach(function (kind) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = '+ ' + KINDS[kind].label;
      var count = guidance.items.filter(function (item) { return item.kind === kind; }).length;
      button.disabled = count >= kindLimit(kind) || guidance.items.length >= MAX_ITEMS;
      button.addEventListener('click', function () {
        guidance.items.push({
          id: makeId(),
          kind: kind,
          scope: { kind: 'task' },
          text: '',
        });
        render(container);
        var areas = container.querySelectorAll('.fg-text');
        if (areas.length) areas[areas.length - 1].focus();
      });
      add.appendChild(button);
    });
    shell.appendChild(add);

    var list = document.createElement('div');
    list.className = 'fg-list';
    if (!guidance.items.length) {
      var empty = document.createElement('div');
      empty.className = 'fg-empty';
      empty.textContent = 'Add guidance only when it will help ProofReady focus. Leaving this empty is fine.';
      list.appendChild(empty);
    }

    guidance.items.forEach(function (item, index) {
      var row = document.createElement('div');
      row.className = 'fg-item';
      row.dataset.guidanceId = item.id;

      var head = document.createElement('div');
      head.className = 'fg-item-head';
      var kind = document.createElement('span');
      kind.className = 'fg-kind';
      kind.textContent = KINDS[item.kind].label;
      head.appendChild(kind);

      if (current.scopes.length > 1 || cleanScope(item.scope).kind !== 'task') {
        var select = document.createElement('select');
        select.className = 'fg-scope';
        select.setAttribute('aria-label', 'Guidance scope');
        current.scopes.forEach(function (scope) {
          var option = document.createElement('option');
          option.value = scopeKey(scope);
          option.textContent = scope.label;
          select.appendChild(option);
        });
        var wanted = scopeKey(item.scope);
        var scopeExists = Array.from(select.options).some(function (option) {
          return option.value === wanted;
        });
        if (!scopeExists) {
          var missing = document.createElement('option');
          missing.value = wanted;
          missing.textContent = 'Scope removed — choose another';
          missing.disabled = true;
          select.insertBefore(missing, select.firstChild);
          row.classList.add('fg-scope-missing');
        }
        select.value = wanted;
        select.addEventListener('change', function () {
          item.scope = scopeFromKey(select.value);
          updateItemWarning(container, row, item);
          if (current.onChange) current.onChange(read(container));
        });
        head.appendChild(select);
      } else {
        item.scope = { kind: 'task' };
      }

      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'fg-remove';
      remove.setAttribute('aria-label', 'Remove guidance item');
      remove.textContent = '×';
      remove.addEventListener('click', function () {
        guidance.items.splice(index, 1);
        render(container);
      });
      head.appendChild(remove);
      row.appendChild(head);

      var textarea = document.createElement('textarea');
      textarea.className = 'fg-text';
      textarea.maxLength = MAX_ITEM;
      textarea.placeholder = placeholderFor(item.kind, current.context);
      textarea.value = item.text;
      textarea.addEventListener('input', function () {
        item.text = textarea.value;
        updateFooter(container);
        updateItemWarning(container, row, item);
        if (current.onChange) current.onChange(read(container));
      });
      row.appendChild(textarea);

      if (item.kind === 'private_anchor') {
        var privateHint = document.createElement('div');
        privateHint.className = 'fg-private';
        privateHint.textContent = 'Used only for checking. It must not become a hidden requirement or appear in student feedback.';
        row.appendChild(privateHint);
      }
      var semanticWarning = document.createElement('div');
      semanticWarning.className = 'fg-requirement-warning';
      semanticWarning.setAttribute('role', 'status');
      semanticWarning.setAttribute('aria-live', 'polite');
      semanticWarning.hidden = true;
      row.appendChild(semanticWarning);
      updateItemWarning(container, row, item);
      list.appendChild(row);
    });
    shell.appendChild(list);

    var foot = document.createElement('div');
    foot.className = 'fg-foot';
    var warning = document.createElement('span');
    warning.textContent = 'Applies to future AI feedback only. Do not include student names, wellbeing or learning-support details, misconduct concerns, marks, bands or model answers.';
    var count = document.createElement('span');
    count.className = 'fg-count';
    foot.appendChild(warning);
    foot.appendChild(count);
    shell.appendChild(foot);
    container.appendChild(shell);
    updateFooter(container);
  }

  function updateFooter(container) {
    var current = state.get(container);
    if (!current) return;
    var count = totalChars(current.guidance.items);
    var label = container.querySelector('.fg-count');
    if (label) {
      label.textContent = count + ' / ' + MAX_TOTAL;
      label.classList.toggle('is-over', count > MAX_TOTAL);
    }
  }

  function mount(container, options) {
    if (!container) return null;
    injectStyles();
    options = options || {};
    state.set(container, {
      guidance: normalise(options.value, options.legacyText),
      scopes: defaultScopes(options.scopes),
      context: cleanContext(options),
      onChange: typeof options.onChange === 'function' ? options.onChange : null,
      getVisibleContext: typeof options.getVisibleContext === 'function'
        ? options.getVisibleContext : null,
      onPromoteRequirement: typeof options.onPromoteRequirement === 'function'
        ? options.onPromoteRequirement : null,
    });
    render(container);
    return container;
  }

  function setScopes(container, scopes) {
    var current = state.get(container);
    if (!current) return;
    current.scopes = defaultScopes(scopes);
    render(container);
  }

  function setContext(container, context) {
    var current = state.get(container);
    if (!current) return;
    current.context = cleanContext(Object.assign({}, current.context, context || {}));
    render(container);
  }

  function read(container) {
    var current = state.get(container);
    if (!current) return { version: VERSION, items: [] };
    return normalise(current.guidance);
  }

  function validate(guidance, container) {
    var normal = normalise(guidance);
    var length = totalChars(normal.items);
    if (length > MAX_TOTAL) return { ok: false, error: 'Feedback guidance must be 2,000 characters or fewer.' };
    var current = container ? state.get(container) : null;
    if (current) {
      var availableScopes = new Set(current.scopes.map(scopeKey));
      var missingScope = normal.items.some(function (item) {
        return scopeKey(item.scope) !== 'task' && !availableScopes.has(scopeKey(item.scope));
      });
      if (missingScope) {
        return {
          ok: false,
          error: 'Some feedback guidance points refer to a question or part that no longer exists. Choose a new scope or remove those points.',
        };
      }
    }
    var counts = {};
    for (var i = 0; i < normal.items.length; i++) {
      var item = normal.items[i];
      counts[item.kind] = (counts[item.kind] || 0) + 1;
      if (counts[item.kind] > kindLimit(item.kind)) {
        return {
          ok: false,
          error: 'Use no more than ' + kindLimit(item.kind) + ' ' +
            KINDS[item.kind].limitLabel + ' items.',
        };
      }
    }
    return { ok: true, value: normal };
  }

  function summaryScopes(scopeContext) {
    if (Array.isArray(scopeContext)) return defaultScopes(scopeContext);
    if (scopeContext && (typeof scopeContext === 'object' || typeof scopeContext === 'function')) {
      var mounted = state.get(scopeContext);
      if (mounted) return mounted.scopes;
      if (Array.isArray(scopeContext.scopes)) return defaultScopes(scopeContext.scopes);
    }
    return null;
  }

  function summaryScopeLabel(scope, scopes) {
    var cleaned = cleanScope(scope);
    var wanted = scopeKey(cleaned);
    var match = scopes.find(function (candidate) {
      return scopeKey(candidate) === wanted;
    });
    if (match && match.label) return match.label;
    if (cleaned.kind === 'question') return 'Question ' + cleaned.id;
    if (cleaned.kind === 'part') return 'Part ' + cleaned.id;
    return 'Whole task';
  }

  function legacySummary(guidance, scopeContext) {
    var normal = normalise(guidance);
    var scopes = summaryScopes(scopeContext);
    return normal.items.map(function (item) {
      var scope = scopes ? ' [' + summaryScopeLabel(item.scope, scopes) + ']' : '';
      return KINDS[item.kind].label + scope + ': ' + item.text;
    }).join('\n');
  }

  global.FeedbackGuidanceUI = {
    mount: mount,
    read: read,
    validate: validate,
    setScopes: setScopes,
    setContext: setContext,
    refreshWarnings: refreshWarnings,
    detectHiddenRequirement: detectHiddenRequirement,
    normalise: normalise,
    legacySummary: legacySummary,
    placeholderFor: placeholderFor,
    kinds: KINDS,
    maxPerKind: Object.assign({}, MAX_PER_KIND),
    maxTotal: MAX_TOTAL,
  };
})(typeof window !== 'undefined' ? window : this);
