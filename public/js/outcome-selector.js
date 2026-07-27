/*
 * Shared teacher outcome selector.
 *
 * Official catalogue objects are deliberately kept intact from the API to the
 * task payload. Custom/school outcomes are validated separately and can never
 * acquire catalogue provenance through this client.
 */
(function () {
  'use strict';

  var DEFAULT_MAX = 12;
  var SEARCH_LIMIT = 20;

  function clone(value) {
    if (value == null) return value;
    return JSON.parse(JSON.stringify(value));
  }

  function clean(value) {
    return typeof value === 'string'
      ? value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim()
      : '';
  }

  function issue(severity, code, message) {
    return { severity: severity, code: code, message: message };
  }

  function safeHttpUrl(value) {
    var text = clean(value);
    if (!text) return '';
    try {
      var parsed = new URL(text, window.location.origin);
      return parsed.protocol === 'https:' || parsed.protocol === 'http:'
        ? parsed.toString()
        : '';
    } catch (_error) {
      return '';
    }
  }

  function syllabusId(ref) {
    return clean(ref && ref.system_id);
  }

  function syllabusIdentity(ref) {
    if (!syllabusId(ref)) return '';
    return JSON.stringify([
      syllabusId(ref),
      clean(ref && ref.system_codename),
      clean(ref && ref.taxonomy_codename),
      ref && ref.publication_year == null ? '' : clean(String(ref.publication_year)),
      clean(ref && ref.official_status && ref.official_status.codename),
      ref && ref.official_status && ref.official_status.year != null
        ? clean(String(ref.official_status.year))
        : '',
      clean(ref && ref.lifecycle),
    ]);
  }

  function sameSyllabus(first, second) {
    var firstIdentity = syllabusIdentity(first);
    var secondIdentity = syllabusIdentity(second);
    return !!firstIdentity && !!secondIdentity && firstIdentity === secondIdentity;
  }

  function isCanonicalSyllabusRef(ref) {
    return !!ref &&
      typeof ref === 'object' &&
      ref.schema_version === 1 &&
      ref.provider === 'nesa_nsw_curriculum_kontent' &&
      ref.workflow_step === 'published' &&
      !!syllabusId(ref) &&
      !!clean(ref.system_codename) &&
      !!clean(ref.title);
  }

  function isOfficialOutcome(value, ref) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    var provenance = value.catalogue;
    var refId = syllabusId(ref);
    return isCanonicalSyllabusRef(ref) &&
      value.source === 'catalogue' &&
      clean(value.id).indexOf('nesa:') === 0 &&
      !!clean(value.code) &&
      !!clean(value.descriptor) &&
      provenance &&
      typeof provenance === 'object' &&
      provenance.provider === 'nesa_nsw_curriculum_kontent' &&
      !!clean(provenance.official_outcome_id) &&
      !!clean(provenance.syllabus_system_id) &&
      clean(provenance.syllabus_system_id) === refId;
  }

  function customSource(value, fallback) {
    if (value && value.source === 'legacy') return 'legacy';
    if (value && value.source === 'teacher') return 'teacher';
    return fallback || 'teacher';
  }

  function normaliseCustom(raw, api, fallbackSource, expectedCourse) {
    if (!api || typeof api.validate !== 'function') {
      var descriptor = clean(raw && raw.descriptor);
      var code = clean(raw && raw.code).toUpperCase();
      var fallbackIssues = [];
      if (!descriptor) {
        fallbackIssues.push(issue(
          'error',
          'descriptor_required',
          'Custom or school outcomes need a full descriptor.',
        ));
      }
      return {
        ok: fallbackIssues.length === 0,
        outcome: descriptor
          ? {
              id: clean(raw && raw.id) || ('custom-' + descriptor.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 64)),
              code: code || undefined,
              descriptor: descriptor,
              source: customSource(raw, fallbackSource),
            }
          : null,
        issues: fallbackIssues,
      };
    }
    var checked = api.validate([raw], {
      requireDescriptors: true,
      maxOutcomes: 1,
      expectedCourse: clean(expectedCourse),
    });
    var outcome = checked.outcomes && checked.outcomes[0]
      ? clone(checked.outcomes[0])
      : null;
    if (outcome) {
      outcome.source = customSource(raw, fallbackSource);
      delete outcome.catalogue;
    }
    return {
      ok: !!checked.ok,
      outcome: outcome,
      issues: Array.isArray(checked.issues) ? checked.issues.slice() : [],
    };
  }

  function normaliseInitialItems(raw, initialRef, api, expectedCourse) {
    var values = Array.isArray(raw) ? raw : (raw == null || raw === '' ? [] : [raw]);
    var items = [];
    values.forEach(function (value) {
      if (syllabusId(initialRef) && isOfficialOutcome(value, initialRef)) {
        items.push({ kind: 'official', raw: clone(value) });
        return;
      }
      if (typeof value === 'string' && api && typeof api.normalise === 'function') {
        var parsedText = api.normalise(value, { requireDescriptors: false }).outcomes || [];
        parsedText.forEach(function (entry) {
          entry.source = 'legacy';
          delete entry.catalogue;
          items.push({ kind: 'custom', raw: clone(entry) });
        });
        return;
      }
      var checked = normaliseCustom(value || {}, api, 'legacy', expectedCourse);
      if (checked.outcome) {
        // An incomplete old "catalogue" object is legacy data, not evidence of
        // an authoritative catalogue selection.
        if (value && value.source === 'catalogue') checked.outcome.source = 'legacy';
        items.push({ kind: 'custom', raw: checked.outcome });
      }
    });
    return items;
  }

  function outcomeKey(outcome) {
    var code = clean(outcome && outcome.code).toUpperCase();
    if (code) return 'code:' + code;
    return 'descriptor:' + clean(outcome && outcome.descriptor).toLowerCase();
  }

  function validateState(state, api) {
    var max = Math.max(1, Math.min(50, Number(state && state.maxOutcomes) || DEFAULT_MAX));
    var items = state && Array.isArray(state.items) ? state.items : [];
    var issues = [];
    var outcomes = [];
    var officialCount = 0;
    var seen = {};
    var selectionRef = state && state.selectionSyllabusRef;
    var activeRef = state && state.activeSyllabusRef;
    var catalogueStatus = clean(state && state.catalogueStatus);
    var selectionCourse = clean(state && state.selectionCourse);
    var course = clean(state && state.course);

    if (items.length > max) {
      issues.push(issue(
        'error',
        'too_many_outcomes',
        'A task can have at most ' + max + ' outcomes.',
      ));
    }

    items.slice(0, max).forEach(function (item) {
      if (item && item.kind === 'official') {
        if (!isOfficialOutcome(item.raw, selectionRef)) {
          issues.push(issue(
            'error',
            'invalid_official_outcome',
            'An official selection is missing its catalogue provenance. Remove it and select it again.',
          ));
          return;
        }
        officialCount += 1;
        outcomes.push(clone(item.raw));
        return;
      }

      var checked = normaliseCustom(item && item.raw, api, 'teacher', course);
      (checked.issues || []).forEach(function (entry) { issues.push(entry); });
      if (checked.outcome) outcomes.push(checked.outcome);
    });

    if (officialCount) {
      if (catalogueStatus !== 'available') {
        issues.push(issue(
          'error',
          'official_catalogue_unverified',
          'Official outcomes cannot be saved until the selected course is verified against the official catalogue.',
        ));
      }
      if (!syllabusId(selectionRef)) {
        issues.push(issue(
          'error',
          'official_syllabus_missing',
          'Official outcomes need their canonical syllabus reference.',
        ));
      }
      if (selectionCourse && course !== selectionCourse) {
        issues.push(issue(
          'error',
          'official_course_changed',
          'The course changed after official outcomes were selected. Remove them and search the new syllabus.',
        ));
      }
      if (syllabusId(activeRef) && !sameSyllabus(selectionRef, activeRef)) {
        issues.push(issue(
          'error',
          'official_syllabus_changed',
          'The selected official outcomes belong to a different syllabus.',
        ));
      }
    }

    outcomes.forEach(function (outcome) {
      var key = outcomeKey(outcome);
      if (!key || key === 'descriptor:') return;
      if (seen[key]) {
        issues.push(issue(
          'error',
          'duplicate_outcome',
          'Remove the duplicate outcome ' + (outcome.code || outcome.descriptor) + '.',
        ));
      }
      seen[key] = true;
    });

    return {
      ok: !issues.some(function (entry) { return entry.severity === 'error'; }),
      outcomes: outcomes,
      issues: issues,
      // A resolved catalogue alone is not task provenance. Custom-only tasks
      // explicitly clear any old syllabus reference.
      syllabus_ref: officialCount ? clone(selectionRef) : null,
    };
  }

  function buildCatalogueUrl(options) {
    var opts = options || {};
    var syllabus = clean(opts.syllabusId);
    var course = clean(opts.course);
    if (!!syllabus === !!course) {
      throw new Error('Exactly one catalogue selector is required.');
    }
    var query = clean(opts.query).slice(0, 120);
    var requestedLimit = Number(opts.limit);
    var limit = Number.isInteger(requestedLimit)
      ? Math.max(1, Math.min(50, requestedLimit))
      : SEARCH_LIMIT;
    var parts = [];
    if (syllabus) parts.push('syllabus_id=' + encodeURIComponent(syllabus));
    else parts.push('course=' + encodeURIComponent(course));
    parts.push('q=' + encodeURIComponent(query));
    parts.push('limit=' + encodeURIComponent(String(limit)));
    return '/api/outcome-catalogue?' + parts.join('&');
  }

  function element(tag, className, text) {
    var node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = String(text);
    return node;
  }

  function button(text, className) {
    var node = element('button', className, text);
    node.type = 'button';
    return node;
  }

  function injectStyles() {
    if (document.getElementById('outcome-selector-styles')) return;
    var style = document.createElement('style');
    style.id = 'outcome-selector-styles';
    style.textContent =
      '.outcome-selector{display:grid;gap:12px}' +
      '.outcome-selector *{box-sizing:border-box}' +
      '.outcome-selector__official,.outcome-selector__custom{border:1px solid #e5ded3;border-radius:10px;padding:13px;background:#fff}' +
      '.outcome-selector__heading{font-weight:700;color:#292524;margin-bottom:4px}' +
      '.outcome-selector__help,.outcome-selector__meta,.outcome-selector__empty{font-size:13px;color:#6b7280;line-height:1.45}' +
      '.outcome-selector__search-row,.outcome-selector__custom-row{display:flex;gap:8px;align-items:flex-start;margin-top:10px}' +
      '.outcome-selector input,.outcome-selector textarea{width:100%;border:1px solid #d6d3d1;border-radius:7px;padding:9px 10px;font:inherit;background:#fff}' +
      '.outcome-selector textarea{min-height:78px;resize:vertical}' +
      '.outcome-selector button{border:1px solid #b8aa97;border-radius:7px;padding:8px 11px;background:#fff;color:#3f352b;font:inherit;font-weight:600;cursor:pointer}' +
      '.outcome-selector button:disabled{opacity:.5;cursor:not-allowed}' +
      '.outcome-selector__status{font-size:13px;line-height:1.45;color:#57534e;margin-top:8px}' +
      '.outcome-selector__status.is-error{color:#b91c1c}' +
      '.outcome-selector__status.is-warning{color:#92400e}' +
      '.outcome-selector__syllabus{border-left:3px solid #8f7356;padding:8px 10px;margin-top:9px;background:#faf8f5}' +
      '.outcome-selector__syllabus-title{font-weight:700;color:#3f352b}' +
      '.outcome-selector__syllabus a{font-size:12px;color:#72583e}' +
      '.outcome-selector__results,.outcome-selector__selected{display:grid;gap:7px;margin-top:9px}' +
      '.outcome-selector__result,.outcome-selector__selection{display:flex;gap:10px;align-items:flex-start;border:1px solid #ece7df;border-radius:8px;padding:9px;background:#fcfbf9}' +
      '.outcome-selector__result-copy,.outcome-selector__selection-copy{min-width:0;flex:1}' +
      '.outcome-selector__code{font-size:13px;font-weight:800;color:#4338ca}' +
      '.outcome-selector__descriptor{font-size:13px;line-height:1.4;color:#44403c;margin-top:2px;white-space:pre-wrap}' +
      '.outcome-selector__badge{display:inline-block;margin-left:6px;padding:1px 6px;border-radius:999px;background:#ede9fe;color:#5b21b6;font-size:11px;font-weight:700}' +
      '.outcome-selector__badge.is-custom{background:#fef3c7;color:#92400e}' +
      '.outcome-selector__selected-head{display:flex;justify-content:space-between;gap:10px;align-items:baseline}' +
      '.outcome-selector__count{font-size:12px;color:#78716c}' +
      '.outcome-selector details summary{cursor:pointer;font-weight:700;color:#3f352b}' +
      '.outcome-selector__import{margin-top:10px;padding-top:10px;border-top:1px solid #eee8df}' +
      '@media(max-width:640px){.outcome-selector__search-row,.outcome-selector__custom-row{display:grid}.outcome-selector__result,.outcome-selector__selection{align-items:stretch}.outcome-selector__result>button,.outcome-selector__selection>button{align-self:start}}';
    document.head.appendChild(style);
  }

  function create(mount, options) {
    if (!mount) throw new Error('Outcome selector mount is required.');
    injectStyles();
    var opts = options || {};
    var api = opts.taskOutcomes || window.TaskOutcomes;
    var max = Math.max(1, Math.min(50, Number(opts.maxOutcomes) || DEFAULT_MAX));
    var courseInput = opts.courseInput || null;
    var state = {
      items: normaliseInitialItems(
        opts.initialOutcomes,
        opts.initialSyllabusRef,
        api,
        opts.initialCourse || (courseInput && courseInput.value),
      ),
      maxOutcomes: max,
      course: clean(opts.initialCourse || (courseInput && courseInput.value)),
      selectionCourse: '',
      selectionSyllabusRef: null,
      activeSyllabusRef: null,
      catalogueStatus: 'idle',
    };
    var hasInitialOfficial = state.items.some(function (item) { return item.kind === 'official'; });
    if (hasInitialOfficial) {
      state.selectionSyllabusRef = clone(opts.initialSyllabusRef);
      state.activeSyllabusRef = clone(opts.initialSyllabusRef);
      state.selectionCourse = state.course;
    }
    var fetchImpl = opts.authFetch || window.authFetch;
    var destroyed = false;
    var requestSequence = 0;
    var courseTimer = null;
    var searchTimer = null;
    var catalogueState = 'idle';
    var catalogueMessage = '';
    var catalogueResults = [];
    var totalMatching = 0;
    var resultsTruncated = false;
    var removalNotice = '';

    mount.textContent = '';
    var root = element('div', 'outcome-selector');
    mount.appendChild(root);

    var official = element('section', 'outcome-selector__official');
    official.appendChild(element('div', 'outcome-selector__heading', 'Official syllabus outcomes'));
    official.appendChild(element(
      'div',
      'outcome-selector__help',
      'Search the official catalogue for the selected course. Official descriptors and provenance are saved exactly as supplied.',
    ));
    var syllabusMount = element('div');
    official.appendChild(syllabusMount);
    var searchRow = element('div', 'outcome-selector__search-row');
    var searchInput = element('input');
    searchInput.type = 'search';
    searchInput.maxLength = 120;
    searchInput.placeholder = 'Search by outcome code or descriptor';
    searchInput.setAttribute('aria-label', 'Search official syllabus outcomes');
    searchRow.appendChild(searchInput);
    var searchButton = button('Search', 'outcome-selector__search-button');
    searchRow.appendChild(searchButton);
    official.appendChild(searchRow);
    var catalogueStatus = element('div', 'outcome-selector__status');
    catalogueStatus.setAttribute('role', 'status');
    catalogueStatus.setAttribute('aria-live', 'polite');
    official.appendChild(catalogueStatus);
    var resultMount = element('div', 'outcome-selector__results');
    official.appendChild(resultMount);
    root.appendChild(official);

    var selectedSection = element('section', 'outcome-selector__official');
    var selectedHead = element('div', 'outcome-selector__selected-head');
    selectedHead.appendChild(element('div', 'outcome-selector__heading', 'Selected outcomes'));
    var countMount = element('div', 'outcome-selector__count');
    selectedHead.appendChild(countMount);
    selectedSection.appendChild(selectedHead);
    var selectedMount = element('div', 'outcome-selector__selected');
    selectedSection.appendChild(selectedMount);
    root.appendChild(selectedSection);

    var customDetails = element('details', 'outcome-selector__custom');
    var customSummary = element('summary', null, 'Custom or school outcome (fallback)');
    customDetails.appendChild(customSummary);
    customDetails.appendChild(element(
      'div',
      'outcome-selector__help',
      'Use this when no official catalogue outcome applies. The code is optional; a full descriptor is required and is saved as teacher-authored.',
    ));
    var customRow = element('div', 'outcome-selector__custom-row');
    var customCode = element('input');
    customCode.placeholder = 'Code (optional)';
    customCode.maxLength = 64;
    customCode.setAttribute('aria-label', 'Custom outcome code, optional');
    var customDescriptor = element('textarea');
    customDescriptor.placeholder = 'Full custom or school outcome descriptor';
    customDescriptor.maxLength = 1000;
    customDescriptor.setAttribute('aria-label', 'Custom outcome descriptor');
    customRow.appendChild(customCode);
    customRow.appendChild(customDescriptor);
    var addCustom = button('Add custom outcome');
    customRow.appendChild(addCustom);
    customDetails.appendChild(customRow);
    var customStatus = element('div', 'outcome-selector__status');
    customStatus.setAttribute('role', 'status');
    customDetails.appendChild(customStatus);
    var importSection = element('div', 'outcome-selector__import');
    importSection.appendChild(element(
      'div',
      'outcome-selector__help',
      'Optional import: paste one custom outcome per line as CODE: descriptor.',
    ));
    var importText = element('textarea');
    importText.placeholder = 'Paste custom or school outcomes';
    importText.maxLength = 12000;
    importText.setAttribute('aria-label', 'Paste custom outcomes');
    importSection.appendChild(importText);
    var importButton = button('Import as custom outcomes');
    importSection.appendChild(importButton);
    customDetails.appendChild(importSection);
    root.appendChild(customDetails);

    function currentValidation() {
      return validateState(state, api);
    }

    function notify() {
      if (typeof opts.onChange === 'function') {
        opts.onChange(currentValidation());
      }
    }

    function renderSyllabus() {
      syllabusMount.textContent = '';
      var ref = state.activeSyllabusRef || state.selectionSyllabusRef;
      if (!ref) return;
      var card = element('div', 'outcome-selector__syllabus');
      var title = clean(ref.title) || 'Official syllabus';
      var year = ref.publication_year == null ? '' : clean(String(ref.publication_year));
      card.appendChild(element('div', 'outcome-selector__syllabus-title', title));
      var statusName = clean(ref.official_status && ref.official_status.name);
      var lifecycle = clean(ref.lifecycle);
      var metadata = [
        year ? 'Version ' + year : '',
        statusName,
        lifecycle ? 'Lifecycle: ' + lifecycle : '',
      ].filter(Boolean).join(' · ');
      if (metadata) card.appendChild(element('div', 'outcome-selector__meta', metadata));
      var source = safeHttpUrl(ref.source_url);
      if (source) {
        var link = element('a', null, 'View official syllabus source');
        link.href = source;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        card.appendChild(link);
      }
      syllabusMount.appendChild(card);
    }

    function setCatalogueStatus(message, kind) {
      catalogueStatus.textContent = message || '';
      catalogueStatus.className = 'outcome-selector__status' +
        (kind ? ' is-' + kind : '');
    }

    function renderResults() {
      resultMount.textContent = '';
      if (catalogueState !== 'available') return;
      if (!catalogueResults.length) {
        resultMount.appendChild(element(
          'div',
          'outcome-selector__empty',
          'No official outcomes match this search.',
        ));
        return;
      }
      catalogueResults.forEach(function (outcome) {
        var row = element('div', 'outcome-selector__result');
        var copy = element('div', 'outcome-selector__result-copy');
        copy.appendChild(element('div', 'outcome-selector__code', clean(outcome.code) || 'Official outcome'));
        copy.appendChild(element('div', 'outcome-selector__descriptor', clean(outcome.descriptor)));
        row.appendChild(copy);
        var add = button('Add');
        var key = outcomeKey(outcome);
        var alreadySelected = state.items.some(function (item) {
          return outcomeKey(item.raw) === key;
        });
        add.disabled = alreadySelected || state.items.length >= max;
        add.addEventListener('click', function () {
          if (state.items.length >= max) {
            setCatalogueStatus('A task can have at most ' + max + ' outcomes.', 'error');
            return;
          }
          if (!isOfficialOutcome(outcome, state.activeSyllabusRef)) {
            setCatalogueStatus(
              'This catalogue result is missing authoritative provenance and cannot be selected.',
              'error',
            );
            return;
          }
          if (
            state.selectionSyllabusRef &&
            !sameSyllabus(state.selectionSyllabusRef, state.activeSyllabusRef)
          ) {
            setCatalogueStatus(
              'Remove outcomes from the previous syllabus before adding this one.',
              'error',
            );
            return;
          }
          if (state.items.some(function (item) { return outcomeKey(item.raw) === key; })) return;
          state.items.push({ kind: 'official', raw: clone(outcome) });
          state.selectionSyllabusRef = clone(state.activeSyllabusRef);
          state.selectionCourse = state.course;
          removalNotice = '';
          render();
          notify();
        });
        row.appendChild(add);
        resultMount.appendChild(row);
      });
    }

    function renderSelected() {
      selectedMount.textContent = '';
      countMount.textContent = state.items.length + ' of ' + max;
      if (!state.items.length) {
        selectedMount.appendChild(element('div', 'outcome-selector__empty', 'No outcomes selected.'));
        return;
      }
      state.items.forEach(function (item, index) {
        var outcome = item.raw || {};
        var row = element('div', 'outcome-selector__selection');
        var copy = element('div', 'outcome-selector__selection-copy');
        var heading = element('div', 'outcome-selector__code', clean(outcome.code) || 'Custom outcome');
        var badge = element(
          'span',
          'outcome-selector__badge' + (item.kind === 'official' ? '' : ' is-custom'),
          item.kind === 'official'
            ? 'Official'
            : (outcome.source === 'legacy' ? 'Legacy/custom' : 'Teacher-authored'),
        );
        heading.appendChild(badge);
        copy.appendChild(heading);
        copy.appendChild(element('div', 'outcome-selector__descriptor', clean(outcome.descriptor)));
        row.appendChild(copy);
        var remove = button('Remove');
        remove.setAttribute('aria-label', 'Remove ' + (clean(outcome.code) || 'custom outcome'));
        remove.addEventListener('click', function () {
          state.items.splice(index, 1);
          if (!state.items.some(function (entry) { return entry.kind === 'official'; })) {
            state.selectionSyllabusRef = null;
            state.selectionCourse = '';
          }
          render();
          notify();
        });
        row.appendChild(remove);
        selectedMount.appendChild(row);
      });
    }

    function render() {
      if (destroyed) return;
      renderSyllabus();
      renderSelected();
      renderResults();
      if (removalNotice) setCatalogueStatus(removalNotice, 'warning');
      else if (catalogueMessage) {
        var kind = catalogueState === 'unavailable' || catalogueState === 'unconfigured'
          ? 'warning'
          : '';
        setCatalogueStatus(catalogueMessage, kind);
      }
      searchInput.disabled = catalogueState !== 'available';
      searchButton.disabled = catalogueState !== 'available';
      addCustom.disabled = state.items.length >= max;
      importButton.disabled = state.items.length >= max;
    }

    async function loadCatalogue(query, selector) {
      if (destroyed || typeof fetchImpl !== 'function') {
        catalogueState = 'unavailable';
        state.catalogueStatus = catalogueState;
        catalogueMessage = 'Official outcome search is unavailable. You can still add a custom or school outcome.';
        render();
        return;
      }
      var course = clean(state.course);
      var refId = selector === 'syllabus' ? syllabusId(state.activeSyllabusRef) : '';
      if (!refId && !course) {
        catalogueState = 'idle';
        state.catalogueStatus = catalogueState;
        catalogueMessage = 'Choose a course to search official outcomes.';
        catalogueResults = [];
        render();
        return;
      }
      var sequence = ++requestSequence;
      catalogueState = 'loading';
      state.catalogueStatus = catalogueState;
      catalogueMessage = 'Loading official syllabus outcomes…';
      catalogueResults = [];
      render();
      try {
        var url = buildCatalogueUrl({
          syllabusId: refId,
          course: refId ? '' : course,
          query: query,
          limit: SEARCH_LIMIT,
        });
        var response = await fetchImpl(url);
        var data = await response.json().catch(function () { return {}; });
        if (destroyed || sequence !== requestSequence) return;
        if (data && data.syllabus_ref) {
          state.activeSyllabusRef = clone(data.syllabus_ref);
        } else if (!refId) {
          state.activeSyllabusRef = null;
        }
        catalogueResults = [];
        totalMatching = Number(data && data.total_matching) || 0;
        resultsTruncated = !!(data && data.truncated);
        if (response.ok && data.status === 'available') {
          catalogueState = 'available';
          catalogueResults = Array.isArray(data.outcomes)
            ? data.outcomes.filter(function (entry) {
                return isOfficialOutcome(entry, state.activeSyllabusRef);
              }).map(clone)
            : [];
          catalogueMessage = totalMatching + ' official outcome' +
            (totalMatching === 1 ? '' : 's') + ' found' +
            (resultsTruncated ? '; refine the search to see more.' : '.');
        } else if (response.ok && data.status === 'unsupported') {
          catalogueState = 'unsupported';
          catalogueMessage = clean(data.reason) ||
            'This syllabus does not expose supported official outcomes. Use the custom or school fallback.';
        } else {
          catalogueState = data.status || 'unavailable';
          catalogueMessage = clean(data.message || data.error) ||
            'Official outcome search is temporarily unavailable. You can still use the custom or school fallback.';
        }
        state.catalogueStatus = catalogueState;
      } catch (_error) {
        if (destroyed || sequence !== requestSequence) return;
        catalogueState = 'unavailable';
        state.catalogueStatus = catalogueState;
        catalogueMessage =
          'Official outcome search is temporarily unavailable. You can still use the custom or school fallback.';
        catalogueResults = [];
      }
      render();
      if (state.items.some(function (item) { return item.kind === 'official'; })) {
        notify();
      }
    }

    function handleCourseChange() {
      var nextCourse = clean(courseInput && courseInput.value);
      if (nextCourse === state.course) return;
      var removed = state.items.filter(function (item) { return item.kind === 'official'; }).length;
      state.course = nextCourse;
      state.activeSyllabusRef = null;
      state.catalogueStatus = 'idle';
      if (removed) {
        state.items = state.items.filter(function (item) { return item.kind !== 'official'; });
        state.selectionSyllabusRef = null;
        state.selectionCourse = '';
        removalNotice = 'Removed ' + removed + ' official outcome' +
          (removed === 1 ? '' : 's') + ' because the course changed. Search the new syllabus to add replacements.';
      } else {
        removalNotice = '';
      }
      notify();
      requestSequence += 1;
      clearTimeout(courseTimer);
      courseTimer = setTimeout(function () {
        loadCatalogue(searchInput.value, 'course');
      }, 300);
      render();
    }

    function addCustomOutcome(raw, source) {
      customStatus.textContent = '';
      customStatus.className = 'outcome-selector__status';
      if (state.items.length >= max) {
        customStatus.textContent = 'A task can have at most ' + max + ' outcomes.';
        customStatus.classList.add('is-error');
        return false;
      }
      var checked = normaliseCustom(raw, api, source || 'teacher', state.course);
      if (!checked.ok || !checked.outcome) {
        var first = (checked.issues || []).find(function (entry) {
          return entry.severity === 'error';
        });
        customStatus.textContent = first
          ? first.message
          : 'Enter a full custom outcome descriptor.';
        customStatus.classList.add('is-error');
        return false;
      }
      var key = outcomeKey(checked.outcome);
      if (state.items.some(function (item) { return outcomeKey(item.raw) === key; })) {
        customStatus.textContent = 'That outcome is already selected.';
        customStatus.classList.add('is-error');
        return false;
      }
      state.items.push({ kind: 'custom', raw: checked.outcome });
      render();
      notify();
      return true;
    }

    addCustom.addEventListener('click', function () {
      if (addCustomOutcome({
        code: customCode.value,
        descriptor: customDescriptor.value,
        source: 'teacher',
      }, 'teacher')) {
        customCode.value = '';
        customDescriptor.value = '';
        customStatus.textContent = 'Custom outcome added as teacher-authored.';
      }
    });

    importButton.addEventListener('click', function () {
      customStatus.textContent = '';
      var checked = api && typeof api.validate === 'function'
        ? api.validate(importText.value, {
            requireDescriptors: true,
            maxOutcomes: max,
            expectedCourse: state.course,
          })
        : { ok: false, outcomes: [], issues: [issue('error', 'unavailable', 'Outcome import is unavailable.')] };
      if (!checked.ok) {
        var first = (checked.issues || []).find(function (entry) {
          return entry.severity === 'error';
        });
        customStatus.textContent = first ? first.message : 'Check the pasted outcomes.';
        customStatus.classList.add('is-error');
        return;
      }
      var added = 0;
      (checked.outcomes || []).forEach(function (entry) {
        if (state.items.length >= max) return;
        entry.source = 'teacher';
        delete entry.catalogue;
        var key = outcomeKey(entry);
        if (state.items.some(function (item) { return outcomeKey(item.raw) === key; })) return;
        state.items.push({ kind: 'custom', raw: clone(entry) });
        added += 1;
      });
      if (!added) {
        customStatus.textContent = 'No new outcomes were found in that text.';
        customStatus.classList.add('is-warning');
        return;
      }
      importText.value = '';
      customStatus.textContent = added + ' custom outcome' + (added === 1 ? '' : 's') + ' imported.';
      render();
      notify();
    });

    searchButton.addEventListener('click', function () {
      loadCatalogue(searchInput.value, state.activeSyllabusRef ? 'syllabus' : 'course');
    });
    searchInput.addEventListener('input', function () {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(function () {
        loadCatalogue(searchInput.value, state.activeSyllabusRef ? 'syllabus' : 'course');
      }, 250);
    });
    searchInput.addEventListener('keydown', function (event) {
      if (event.key === 'Enter') {
        event.preventDefault();
        clearTimeout(searchTimer);
        loadCatalogue(searchInput.value, state.activeSyllabusRef ? 'syllabus' : 'course');
      }
    });

    var courseListener = handleCourseChange;
    var courseBlurListener = handleCourseChange;
    var documentClickListener = function (event) {
      var target = event.target;
      if (!target || !target.closest || !target.closest('.course-suggestion')) return;
      setTimeout(handleCourseChange, 0);
    };
    if (courseInput) {
      courseInput.addEventListener('input', courseListener);
      courseInput.addEventListener('change', courseListener);
      courseInput.addEventListener('blur', courseBlurListener);
      document.addEventListener('click', documentClickListener);
    }

    render();
    // Resolve an edit from its exact stored course as well. The server-owned
    // course map is authoritative; if that map now points at a different
    // syllabus/version, validation must detect the mismatch instead of trusting
    // a stale stored syllabus id.
    if (state.course) loadCatalogue('', 'course');
    else {
      catalogueMessage = 'Choose a course to search official outcomes.';
      render();
    }

    return {
      validate: currentValidation,
      getOutcomes: function () { return currentValidation().outcomes; },
      getSyllabusRef: function () { return currentValidation().syllabus_ref; },
      focus: function () {
        if (!searchInput.disabled) searchInput.focus();
        else {
          customDetails.open = true;
          customDescriptor.focus();
        }
      },
      setCourse: function (value) {
        if (courseInput) courseInput.value = value == null ? '' : String(value);
        handleCourseChange();
      },
      destroy: function () {
        destroyed = true;
        requestSequence += 1;
        clearTimeout(courseTimer);
        clearTimeout(searchTimer);
        if (courseInput) {
          courseInput.removeEventListener('input', courseListener);
          courseInput.removeEventListener('change', courseListener);
          courseInput.removeEventListener('blur', courseBlurListener);
          document.removeEventListener('click', documentClickListener);
        }
        mount.textContent = '';
      },
    };
  }

  window.OutcomeSelector = {
    create: create,
    buildCatalogueUrl: buildCatalogueUrl,
    isOfficialOutcome: isOfficialOutcome,
    normaliseInitialItems: normaliseInitialItems,
    sameSyllabus: sameSyllabus,
    validateState: validateState,
  };
})();
