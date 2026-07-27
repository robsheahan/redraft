/**
 * Rubric parsing and rendering — converts teacher's pasted criteria text
 * into a structured band-based table when possible, or falls back to a
 * plain formatted text block.
 */

(function(global) {
  var MAX_RUBRIC_ROWS = 12;
  var MAX_DETAILS_PER_ROW = 12;
  var MAX_TOTAL_DETAILS = 72;
  var MAX_DETAIL_CHARS = 1500;

  function withinRubricLimits(parsed) {
    if (!parsed) return null;
    var rows = parsed.format === 'band' ? parsed.bands : parsed.criteria;
    if (!Array.isArray(rows) || rows.length < 1 || rows.length > MAX_RUBRIC_ROWS) return null;
    var totalDetails = 0;
    for (var i = 0; i < rows.length; i++) {
      var details = parsed.format === 'band' ? rows[i].criteria : rows[i].details;
      if (!Array.isArray(details) || details.length > MAX_DETAILS_PER_ROW) return null;
      totalDetails += details.length;
      if (totalDetails > MAX_TOTAL_DETAILS) return null;
      if (details.some(function(detail) {
        return typeof detail !== 'string' || !detail.trim() || detail.length > MAX_DETAIL_CHARS;
      })) return null;
    }
    return parsed;
  }

  /**
   * Parse a criteria text blob into structured band rows.
   * Returns { bands: [{range, criteria[]}], headers: [] } or null if no band structure.
   */
  function parseRubric(text) {
    if (!text) return null;
    var cleaned = text.replace(/\r\n/g, '\n');

    // Normalise bullet points to • for consistency
    cleaned = cleaned.replace(/^\*\s/gm, '• ').replace(/\n\*\s/g, '\n• ');

    // First-pass: structured pipe-table parsing. Many teachers paste rubrics
    // as a 2-column markdown table with EITHER (band-range | descriptor) OR
    // (criterion text | marks). The naive pipe→newline approach loses this
    // structure. Detect a real pipe table and return it as criterion-list
    // format directly.
    var pipeRows = [];
    cleaned.split('\n').forEach(function(raw) {
      var line = raw.trim();
      if (!line.startsWith('|') || !line.endsWith('|')) return;
      var cells = line.split('|').slice(1, -1).map(function(c) { return c.trim(); });
      if (cells.length < 2) return;
      // Skip separator rows (only -, :, space, |)
      if (cells.every(function(c) { return /^[\s\-:]*$/.test(c); })) return;
      // Skip empty rows
      if (cells.every(function(c) { return !c; })) return;
      pipeRows.push(cells);
    });
    if (pipeRows.length >= 2) {
      // First row is the header if its cells look like header words
      var TABLE_HEADER_WORDS = /^(range|descriptor|description|band|bands?|criteria|criterion|marks?|grade|label|level|performance\s+level|standard|standards|id|criterion\s+id|guidelines?)$/i;
      var firstLooksLikeHeader = pipeRows[0].every(function(c) {
        return TABLE_HEADER_WORDS.test(c) || c.length === 0;
      });
      var headerCells = firstLooksLikeHeader ? pipeRows[0] : [];
      var dataRows = firstLooksLikeHeader ? pipeRows.slice(1) : pipeRows;
      if (dataRows.length >= 2 && dataRows[0].length >= 2) {
        // Detect which column holds short numeric values ("6", "(13-15)",
        // "13-15 marks"). A leading range/grade column denotes performance
        // bands; a final marks column denotes separable criteria.
        var numericCell = /^\(?\s*\d{1,2}(?:\s*(?:to|[–—\-])\s*\d{1,2})?\s*\)?\s*(?:marks?)?$/i;
        var numericCol = -1;
        for (var column = 0; column < dataRows[0].length; column++) {
          if (dataRows.every(function(row) { return numericCell.test(row[column] || ''); })) {
            numericCol = column;
            break;
          }
        }
        if (numericCol >= 0) {
          var bandLetterCol = -1;
          for (var before = 0; before < numericCol; before++) {
            if (dataRows.every(function(row) {
              return /^(?:(?:band|grade)\s+)?[A-G]$/i.test(row[before] || '');
            })) {
              bandLetterCol = before;
              break;
            }
          }
          var bandLabelCol = -1;
          for (var labelColumn = 0; labelColumn < headerCells.length; labelColumn++) {
            if (/^(?:label|level|performance\s+level|standard|standards)$/i.test(headerCells[labelColumn])) {
              bandLabelCol = labelColumn;
              break;
            }
          }
          var isBandTable = numericCol === 0 || bandLetterCol >= 0;
          if (isBandTable) {
            var tableBands = dataRows.map(function(row) {
              var range = (row[numericCol] || '')
                .replace(/\s+marks?$/i, '')
                .replace(/\s+to\s+/i, '–')
                .replace(/[—-]/g, '–')
                .replace(/[()]/g, '')
                .trim();
              var letter = bandLetterCol >= 0
                ? (row[bandLetterCol] || '').replace(/^(?:band|grade)\s+/i, '').trim()
                : null;
              var label = bandLabelCol >= 0 ? (row[bandLabelCol] || '').trim() : null;
              var descriptors = row.filter(function(cell, cellIndex) {
                return cellIndex !== numericCol
                  && cellIndex !== bandLetterCol
                  && cellIndex !== bandLabelCol;
              }).map(function(cell) { return cell.trim(); }).filter(Boolean);
              return { range: range, criteria: descriptors, letter: letter || null, label: label || null };
            });
            var limitedTableBands = withinRubricLimits({ bands: tableBands, format: 'band' });
            if (limitedTableBands && tableBands.length >= 2) return limitedTableBands;
          } else {
            var criterionIdCol = -1;
            for (var idColumn = 0; idColumn < dataRows[0].length; idColumn++) {
              if (idColumn !== numericCol && dataRows.every(function(row) {
                return /^C\d{1,2}$/i.test(row[idColumn] || '');
              })) {
                criterionIdCol = idColumn;
                break;
              }
            }
            var criteria = dataRows.map(function(row) {
              var marks = (row[numericCol] || '').replace(/\s+marks?$/i, '').replace(/[—-]/g, '–').trim();
              var desc = row.filter(function(_, cellIndex) {
                return cellIndex !== numericCol && cellIndex !== criterionIdCol;
              }).join(' ').trim();
              var parsedCriterion = { name: desc, range: marks, details: [] };
              if (criterionIdCol >= 0) parsedCriterion.id = row[criterionIdCol].toUpperCase();
              return parsedCriterion;
            }).filter(function(c) { return c.name; });
            var limitedTableCriteria = withinRubricLimits({ criteria: criteria, format: 'criterion' });
            if (limitedTableCriteria && criteria.length >= 2) return limitedTableCriteria;
          }
        }
      }
    }

    // Strip common header noise up front so it doesn't end up as a criterion
    var headerStrips = [
      /marking\s*(rubric|criteria|guidelines?)\s*(\(\s*\d+\s*marks?\s*\))?/gi,
      /band\s*descriptors?/gi,
      /band\s*\/?\s*descriptor/gi,
      /range\s*\/?\s*descriptors?/gi,
      /range\s*\/?\s*criteria/gi,
      /criterion\s*\/?\s*(range|marks?)/gi,
      /\(\s*out\s+of\s+\d+\s*\)/gi,
    ];
    headerStrips.forEach(function(p) { cleaned = cleaned.replace(p, '\n'); });

    // Markdown pipe-table support. Many teachers paste rubrics in this shape:
    //   | Range | Descriptor |
    //   |---|---|
    //   | 13 to 15 | Sophisticated evaluation... |
    //   | 10 to 12 | Effective evaluation...     |
    // Normalise "X to Y" to "X–Y", drop separator rows, and replace pipes
    // with newlines so each cell ends up on its own line for the regular
    // parser below.
    cleaned = cleaned.replace(/(\d{1,2})\s+to\s+(\d{1,2})/gi, '$1–$2');
    // Normalise multi-hyphen ranges ("21--25", "21 -- 25") to en-dash —
    // some teacher rubrics come out of Word/markdown with double hyphens.
    cleaned = cleaned.replace(/(\d{1,2})\s*-{2,}\s*(\d{1,2})/g, '$1–$2');
    // Flattened-table rescue: when a rubric was pasted from a table that
    // lost its column breaks, the highest band's range can end up glued to
    // a leading "MarksCriteria" header — e.g. "MarksCriteria17–20Provides
    // a sustained...". Insert a newline whenever a mark-range is glued
    // directly to a letter on either side (no whitespace). Lines that
    // already have whitespace around the range are unaffected, so this is
    // safe to run unconditionally.
    cleaned = cleaned.replace(/([a-zA-Z\.\)])(\d{1,2}\s*[–\-]\s*\d{1,2})/g, '$1\n$2');
    cleaned = cleaned.replace(/(\d{1,2}\s*[–\-]\s*\d{1,2})([A-Z])/g, '$1\n$2');
    cleaned = cleaned.replace(/^[\s|:\-]+$/gm, '');
    cleaned = cleaned.replace(/\|/g, '\n');

    // Split by newlines first
    var lines = cleaned.split('\n').map(function(l) { return l.trim(); }).filter(function(l) { return l; });

    // Drop pure markdown-table header cells ("Range", "Descriptor", etc.)
    // These are usually one-word lines after the pipe-split above.
    var TABLE_HEADERS = /^(range|descriptor|band|criteria|criterion|marks?|description|grade|level|guidelines?|standards?)$/i;
    lines = lines.filter(function(l) { return !TABLE_HEADERS.test(l); });

    // If we have fewer than 3 lines, try to split the blob by rubric-shaped patterns
    if (lines.length < 3) {
      var blob = lines.join(' ') || cleaned;

      // 1. Letter-band headers: "A (17–20)", "B (13-16)", "Band A (17-20)",
      //    "Grade A (21-25)", etc. Insert a newline before each occurrence
      //    so the header lands on its own line.
      blob = blob.replace(/\s*(?:(?:Band|Grade)\s+)?([A-G])\s*\(\s*(\d{1,2})\s*[–\-]\s*(\d{1,2})\s*\)\s*/g, '\n$1 ($2–$3) ');

      // 2. Mark-range headers followed by a bullet or capitalised word
      blob = blob.replace(/(\S)(\d{1,2}\s*[–\-]\s*\d{1,2})(\s*[•*\-])/g, '$1\n$2$3');
      blob = blob.replace(/(\S)(\d{1,2}\s*[–\-]\s*\d{1,2})(\s+[A-Z])/g, '$1\n$2$3');
      blob = blob.replace(/(\S)(\d{1,2}\s*[–\-]\s*\d{1,2}\s*marks?)/gi, '$1\n$2');

      // 2b. Flattened-table rescue: range glued to text on either side with
      // no whitespace ("...terms.16–20Effective..."). Split before the range
      // when it follows a letter/punctuation, and after the range when
      // followed by an uppercase letter. Keeps the range on its own line.
      blob = blob.replace(/([a-zA-Z\.\)])(\d{1,2}\s*[–\-]\s*\d{1,2})/g, '$1\n$2');
      blob = blob.replace(/(\d{1,2}\s*[–\-]\s*\d{1,2})([A-Z])/g, '$1\n$2');

      // 3. Bullet markers inline
      blob = blob.replace(/([^\n])(\s*•\s)/g, '$1\n$2');
      blob = blob.replace(/([^\n])(\s*\*\s)/g, '$1\n• ');

      // 4. "Criterion N:" / "Criteria N:" / "N." inline
      blob = blob.replace(/([^\n])\s*((?:Criteri[ao]\s+)\d+[\.\):]\s*)/gi, '$1\n$2');

      lines = blob.split('\n').map(function(l) { return l.trim(); }).filter(function(l) { return l; });
    }

    // Detect band-based rubric: lines that look like mark ranges,
    // optionally prefixed with a band letter ("A", "Band A", "Grade A").
    // Single-number bands ("A (4): Highly Developed") also supported for
    // small mark allocations. "marks" can appear either inside or outside
    // the parens.
    var markRangeRegex = /^(?:(?:Band|Grade)\s+)?([A-G])?\s*\(?\s*(\d{1,2})(?:\s*[–\-]\s*(\d{1,2}))?\s*(?:marks?)?\s*\)?\s*(?:marks?)?\s*$/i;
    // NESA-standard band labels — when one of these appears after the range
    // on the band header line, store it as a band label rather than mixing
    // it into the criterion bullets.
    var BAND_LABEL_RE = /^(outstanding|high|sound|basic|elementary|highly\s+developed|well\s+developed|developing|minimal|extensive|sophisticated|substantial|effective|thorough|comprehensive|adequate|clear|limited|simple|inadequate|excellent|good|fair|poor|exemplary|proficient|approaching|emerging|beginning|not\s+demonstrated)$/i;
    var bands = [];
    var currentBand = null;

    function pushBand(letter, low, high) {
      currentBand = {
        range: low + '–' + (high || low),
        criteria: [],
        letter: letter || null,
        label: null,
      };
      bands.push(currentBand);
      return currentBand;
    }

    for (var i = 0; i < lines.length; i++) {
      var line = lines[i];

      // Skip noise headers
      var isNoise = false;
      for (var j = 0; j < headerStrips.length; j++) {
        if (headerStrips[j].test(line)) {
          isNoise = true;
          break;
        }
      }
      // Reset regex state (global flag)
      headerStrips.forEach(function(p) { p.lastIndex = 0; });
      if (isNoise) continue;

      // Check if this line is a band marker
      var bandMatch = line.match(markRangeRegex);
      if (bandMatch) {
        pushBand(bandMatch[1], bandMatch[2], bandMatch[3]);
        continue;
      }

      // Also detect inline band headers like "13-15 marks Description..." or
      // "A (17–20): Highly Developed" or "Grade A (21–25 marks) Description..."
      // followed by content on the same line.
      var inlineBandMatch = line.match(/^(?:(?:Band|Grade)\s+)?([A-G])?\s*\(?\s*(\d{1,2})(?:\s*[–\-]\s*(\d{1,2}))?\s*(?:marks?)?\s*\)?\s*(?:marks?)?\s*[:\-]?\s*(.+)$/i);
      var explicitCriterionLine = /^(?:(?:criterion|criteria)\s*\d{1,2}|C\d{1,2})\s*[\.\):\-]/i.test(line);
      if (inlineBandMatch && !line.match(/^•/) && !explicitCriterionLine) {
        pushBand(inlineBandMatch[1], inlineBandMatch[2], inlineBandMatch[3]);
        var rest = inlineBandMatch[4].trim().replace(/^[•*\-]\s*/, '');
        if (rest && BAND_LABEL_RE.test(rest)) {
          currentBand.label = rest;
        } else if (rest) {
          var labelledDescriptor = rest.match(/^([^:–—]+)\s*[:–—]\s*(.+)$/);
          if (labelledDescriptor && BAND_LABEL_RE.test(labelledDescriptor[1].trim())) {
            currentBand.label = labelledDescriptor[1].trim();
            currentBand.criteria.push(labelledDescriptor[2].trim());
          } else {
            currentBand.criteria.push(rest);
          }
        }
        continue;
      }

      // Otherwise, add to current band's criteria (strip leading bullet markers)
      if (currentBand) {
        var criterion = line.replace(/^[•*\-]\s*/, '').trim();
        if (criterion) currentBand.criteria.push(criterion);
      }
    }

    // Only return structured if we found at least 2 bands
    if (bands.length >= 2) {
      // Sort by upper bound descending so highest band is first
      bands.sort(function(a, b) {
        var aHigh = parseInt(a.range.split('–')[1]);
        var bHigh = parseInt(b.range.split('–')[1]);
        return bHigh - aHigh;
      });
      return withinRubricLimits({ bands: bands, format: 'band' });
    }

    // Second try: criterion-list format — lines like
    //   "Criterion 1: Knowledge (3-5 marks)"
    //   "Criteria 1: Use of examples (3-5)"
    //   "1. Analysis 2-4 marks"
    // each followed by an optional bullet-pointed description.
    var criterionHeaderRegex = /^(?:(?:criterion|criteria)\s*)?((?:C)?\d{1,2})\s*[\.\):\-]\s*(.+)$/i;
    var criteria = [];
    var currentCriterion = null;
    for (var k = 0; k < lines.length; k++) {
      var line2 = lines[k];
      var isHeaderNoise = headerStrips.some(function(p) { var r = p.test(line2); p.lastIndex = 0; return r; });
      if (isHeaderNoise) continue;

      var mCrit = line2.match(criterionHeaderRegex);
      // Need the rest of the line to look like a criterion name (not a mark range line)
      if (mCrit && !markRangeRegex.test(line2)) {
        // Extract mark range if present within the criterion name
        var suppliedId = /^C\d{1,2}$/i.test(mCrit[1]) ? mCrit[1].toUpperCase() : null;
        var rest = mCrit[2];
        var allocationPattern = /\(?\s*(\d{1,2}(?:\s*[–\-]\s*\d{1,2})?)\s*\)?\s*marks?\s*\)?/i;
        var rangeMatch = rest.match(allocationPattern);
        var range = rangeMatch ? rangeMatch[1].replace(/-/g, '–') : '';
        var name = rest.replace(allocationPattern, '').trim();
        currentCriterion = { name: name || rest.trim(), range: range, details: [] };
        if (suppliedId) currentCriterion.id = suppliedId;
        criteria.push(currentCriterion);
        continue;
      }

      if (currentCriterion) {
        var detail = line2.replace(/^[•*\-]\s*/, '').trim();
        if (detail) currentCriterion.details.push(detail);
      }
    }

    if (criteria.length >= 2) {
      return withinRubricLimits({ criteria: criteria, format: 'criterion' });
    }

    // Third try: multi-part rubric (HSC short-answer-style)
    //   Part (a) - 3 marks: Identifies relevant features...
    //   Part (b) - 5 marks: Considers both usefulness AND limitations...
    //   Part (c) - 12 marks:
    //   - 10 to 12: Sustained evaluation...
    //   - 7 to 9: Some evaluation...
    // Each "Part" becomes a criterion. Sub-bands underneath a part become
    // detail bullets within that part's row.
    var partHeaderRegex = /^part\s*\(?([a-z]|[ivxlcdm]+)\)?\s*[-–:]\s*(\d+)\s*marks?\s*[:\-]?\s*(.*)$/i;
    var subBandRegex = /^(\d{1,2})\s*(?:to|[–\-])\s*(\d{1,2})\s*[:\-]\s*(.+)$/i;
    var parts = [];
    var currentPart = null;
    for (var p = 0; p < lines.length; p++) {
      var pline = lines[p];
      var pIsHeaderNoise = headerStrips.some(function(pat) { var r = pat.test(pline); pat.lastIndex = 0; return r; });
      if (pIsHeaderNoise) continue;

      var pm = pline.match(partHeaderRegex);
      if (pm) {
        if (currentPart) parts.push(currentPart);
        currentPart = {
          letter: pm[1],
          marks: pm[2],
          description: pm[3] ? pm[3].trim() : '',
          subBands: [],
        };
        continue;
      }
      if (!currentPart) continue;

      // Strip leading bullet markers, then test as a sub-band line
      var stripped = pline.replace(/^[\-•*]\s*/, '').trim();
      var sm = stripped.match(subBandRegex);
      if (sm) {
        currentPart.subBands.push({
          range: sm[1] + '-' + sm[2],
          text: sm[3].trim(),
        });
        continue;
      }
      // Otherwise extend the part's description
      if (currentPart.description) {
        currentPart.description += ' ' + stripped;
      } else if (stripped) {
        currentPart.description = stripped;
      }
    }
    if (currentPart) parts.push(currentPart);

    if (parts.length >= 2) {
      var partCriteria = parts.map(function(part) {
        var details = [];
        if (part.description) details.push(part.description);
        part.subBands.forEach(function(b) {
          details.push(b.range + ': ' + b.text);
        });
        return {
          name: 'Part (' + part.letter + ')',
          range: part.marks,
          details: details,
        };
      });
      return withinRubricLimits({ criteria: partCriteria, format: 'criterion' });
    }

    return null;
  }

  /**
   * Render rubric as HTML — either a structured table or a formatted text block.
   */
  // Normalise any range string to "X - Y" format (spaced hyphen).
  // Handles "17 to 20", "17-20", "17–20", "(17-20)", "17 marks", etc.
  function formatRange(s) {
    if (!s) return '';
    var str = String(s)
      .replace(/[()]/g, '')
      .replace(/(\d{1,2})\s*(?:to|[–\-])\s*(\d{1,2})/i, '$1 - $2')
      .replace(/\s+marks?$/i, '')
      .trim();
    // Collapse "5 - 5" → "5" for single-mark bands.
    var dup = str.match(/^(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)$/);
    if (dup && dup[1] === dup[2]) return dup[1];
    return str;
  }

  // Parse a range string like "3-5", "3–5", "(3-5)" into {min, max}.
  // In an analytic criterion, "Analysis (3 marks)" means an allocation of
  // 0–3, not the single attainable score 3. Band lookup can opt out so a
  // one-score band such as "5" still means 5–5.
  function parseRange(rangeStr, singleIsMaximum) {
    if (!rangeStr) return null;
    var s = String(rangeStr).replace(/[–—]/g, '-');
    var m = s.match(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/);
    if (!m) {
      // Single-number criterion allocation like "3 marks" → 0–3 by default.
      var n = s.match(/(\d+(?:\.\d+)?)/);
      if (n) {
        var v = parseFloat(n[1]);
        return singleIsMaximum === false ? { min: v, max: v } : { min: 0, max: v };
      }
      return null;
    }
    return { min: parseFloat(m[1]), max: parseFloat(m[2]) };
  }

  function rangeContains(rangeStr, mark) {
    var b = parseRange(rangeStr, false);
    if (!b || mark == null || isNaN(mark)) return false;
    return mark >= b.min && mark <= b.max;
  }

  function renderRubric(textOrStructured, escapeFn, structured, opts) {
    var e = escapeFn || function(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); };
    opts = opts || {};
    var mode = opts.mode || 'display';  // 'display' | 'mark-entry' | 'graded'
    var marks = opts.marks;

    // New signature: renderRubric(rawText, escapeFn, structuredRubric, opts).
    // If a server-parsed structured rubric is supplied, use it directly —
    // skip the regex parser entirely. Falls back to the regex parser when
    // no structured rubric is available (legacy tasks, parse failed).
    var parsed = (structured && (structured.format === 'band' || structured.format === 'criterion'))
      ? withinRubricLimits(structured)
      : null;
    var text = textOrStructured;
    if (!parsed) {
      if (!text) return '';
      parsed = parseRubric(text);
    }

    if (parsed && parsed.format === 'band') {
      var awardedBandMark = (marks && typeof marks.mark === 'number') ? marks.mark : null;
      var html = '<div class="rubric-table" data-rubric-format="band" data-rubric-mode="' + mode + '">';
      parsed.bands.forEach(function(band) {
        var isMarked = (mode === 'graded' && rangeContains(band.range, awardedBandMark));
        html += '<div class="rubric-row' + (isMarked ? ' rubric-row--marked' : '') + '" data-band-range="' + e(band.range) + '">';
        html += '<div class="rubric-band">';
        if (band.letter) html += '<div class="rubric-band-letter">' + e(band.letter) + '</div>';
        html += '<div class="rubric-band-range">' + e(formatRange(band.range)) + '</div>';
        if (band.label) html += '<div class="rubric-band-label">' + e(band.label) + '</div>';
        html += '</div>';
        html += '<div class="rubric-criteria">';
        if (band.criteria.length > 0) {
          html += '<ul>';
          band.criteria.forEach(function(c) { html += '<li>' + e(c) + '</li>'; });
          html += '</ul>';
        }
        html += '</div>';
        html += '</div>';
      });
      html += '</div>';
      if (mode === 'mark-entry') {
        html += '<div class="rubric-mark-entry-overall">';
        html += '<label>Overall mark <input type="number" class="rubric-mark-input rubric-mark-overall" data-mode="band" min="0" step="0.5"></label>';
        html += '</div>';
      } else if (mode === 'graded' && awardedBandMark != null) {
        html += '<div class="rubric-graded-summary">Awarded: <strong>' + e(String(awardedBandMark)) + '</strong></div>';
      }
      return html;
    }

    if (parsed && parsed.format === 'criterion') {
      var html2 = '<div class="rubric-table" data-rubric-format="criterion" data-rubric-mode="' + mode + '">';
      parsed.criteria.forEach(function(crit, i) {
        var bounds = parseRange(crit.range);
        var awardedMark = null;
        if (mode === 'graded' && Array.isArray(marks)) {
          var found = marks.find(function(m) { return m.name === crit.name; });
          if (found && typeof found.mark === 'number') awardedMark = found.mark;
        }
        var isMarked = awardedMark != null;
        html2 += '<div class="rubric-row' + (isMarked ? ' rubric-row--marked' : '') + '" data-criterion-index="' + i + '" data-criterion-name="' + e(crit.name) + '">';
        html2 += '<div class="rubric-band"><div class="rubric-band-range">' + (crit.range ? e(formatRange(crit.range)) : String(i + 1)) + '</div></div>';
        html2 += '<div class="rubric-criteria">';
        html2 += '<div style="font-weight:700;color:#1f2937;margin-bottom:' + (crit.details.length > 0 ? '6px' : '0') + '">' + e(crit.name) + '</div>';
        if (crit.details.length > 0) {
          html2 += '<ul>';
          crit.details.forEach(function(d) { html2 += '<li>' + e(d) + '</li>'; });
          html2 += '</ul>';
        }
        html2 += '</div>';
        if (mode === 'mark-entry') {
          var minAttr = bounds ? ' min="' + bounds.min + '"' : '';
          var maxAttr = bounds ? ' max="' + bounds.max + '"' : '';
          var maxLabel = bounds ? ('/' + bounds.max) : '';
          html2 += '<div class="rubric-input-cell"><input type="number" class="rubric-mark-input" data-mode="criterion" data-criterion-name="' + e(crit.name) + '" data-criterion-max="' + (bounds ? bounds.max : '') + '"' + minAttr + maxAttr + ' step="0.5"><span class="rubric-input-max">' + e(maxLabel) + '</span></div>';
        } else if (mode === 'graded' && awardedMark != null) {
          var maxStr = bounds ? ('/' + bounds.max) : '';
          html2 += '<div class="rubric-input-cell rubric-awarded"><strong>' + e(String(awardedMark)) + '</strong>' + e(maxStr) + '</div>';
        }
        html2 += '</div>';
      });
      html2 += '</div>';
      return html2;
    }

    // Fallback: formatted text block, converting * to •
    var normalised = text.replace(/^\*\s/gm, '• ').replace(/\n\*\s/g, '\n• ');
    return '<div class="criteria-block">' + e(normalised) + '</div>';
  }

  function criteriaStructuredMarkTotal(structured) {
    if (!structured || structured.format !== 'criterion' || !Array.isArray(structured.criteria)) return null;
    var total = 0;
    for (var i = 0; i < structured.criteria.length; i++) {
      var bounds = parseRange(structured.criteria[i] && structured.criteria[i].range);
      if (!bounds || !Number.isFinite(bounds.max)) return null;
      total += bounds.max;
    }
    return total;
  }

  function renderCriteriaUsePreview(structured, escapeFn, meta) {
    if (!structured || structured.format !== 'criterion' || !Array.isArray(structured.criteria)) return '';
    var e = escapeFn || function(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function(c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; }); };
    var generation = structured.generation || {};
    var total = criteriaStructuredMarkTotal(structured);
    var expected = meta && Number.isFinite(Number(meta.total_marks)) ? Number(meta.total_marks) : null;
    var kind = (meta && meta.rubric_kind) || generation.rubric_kind || '';
    var kindLabel = kind === 'success_criteria' ? 'Focused success criteria'
      : kind === 'analytic_criteria' ? 'Analytic criteria' : 'Structured criteria';
    var outcomes = Array.isArray(generation.outcome_coverage) ? generation.outcome_coverage : [];
    var outcomeLabels = {};
    outcomes.forEach(function(outcome) {
      if (!outcome || !outcome.outcome_id) return;
      outcomeLabels[outcome.outcome_id] = outcome.code || outcome.descriptor || outcome.outcome_id;
    });
    var aligned = outcomes.filter(function(o) { return o && o.status === 'aligned'; });
    var unresolved = outcomes.filter(function(o) { return o && o.status === 'unresolved'; });
    var notAligned = outcomes.filter(function(o) { return o && o.status === 'not_aligned'; });
    var requirements = Array.isArray(generation.task_coverage) ? generation.task_coverage : [];
    var uncovered = requirements.filter(function(r) { return !Array.isArray(r && r.criterion_ids) || r.criterion_ids.length === 0; });
    var marksOk = expected == null || total == null || expected === total;

    var html = '<div class="criteria-use-preview"><div class="criteria-use-title">How ProofReady will use this</div>';
    html += '<div class="criteria-use-stats"><span><strong>' + e(String(structured.criteria.length)) + '</strong> criteria</span>';
    if (total != null) {
      html += '<span class="' + (marksOk ? '' : 'is-warning') + '"><strong>' + e(String(total)) + '</strong>';
      html += expected != null ? ' / ' + e(String(expected)) + ' marks allocated</span>' : ' marks allocated</span>';
    }
    html += '<span>' + e(kindLabel) + '</span></div><div class="criteria-use-list">';
    structured.criteria.forEach(function(criterion) {
      var bounds = parseRange(criterion && criterion.range);
      html += '<div><strong>' + e((criterion && criterion.name) || 'Unnamed criterion') + '</strong>';
      if (bounds) html += ' · ' + e(String(bounds.max)) + ' mark' + (bounds.max === 1 ? '' : 's');
      var refs = Array.isArray(criterion && criterion.outcome_references) ? criterion.outcome_references : [];
      if (refs.length) html += ' · outcomes ' + e(refs.map(function(ref) { return outcomeLabels[ref] || ref; }).join(', '));
      html += '</div>';
    });
    html += '</div>';
    if (outcomes.length) {
      html += '<div class="criteria-use-coverage"><strong>Outcome coverage:</strong> ' + e(String(aligned.length)) + ' aligned';
      if (notAligned.length) html += ', <span class="is-warning">' + e(String(notAligned.length)) + ' not yet represented</span>';
      if (unresolved.length) html += ', <span class="is-warning">' + e(String(unresolved.length)) + ' need a descriptor</span>';
      html += '</div>';
    } else {
      html += '<div class="criteria-use-coverage">No syllabus outcomes were supplied for alignment.</div>';
    }
    if (!marksOk) html += '<div class="criteria-use-warning">The criterion allocations do not match the task total. Regenerate or edit the task marks before saving.</div>';
    if (uncovered.length) html += '<div class="criteria-use-warning">' + e(String(uncovered.length)) + ' task requirement' + (uncovered.length === 1 ? ' is' : 's are') + ' not covered.</div>';
    html += '<div class="criteria-use-note">Feedback is checked against these criteria and their linked outcomes. You can edit the wording; manual edits are re-checked when you save.</div></div>';
    return html;
  }

  global.parseRubric = parseRubric;
  global.renderRubric = renderRubric;
  global.rubricParseRange = parseRange;
  global.rubricRangeContains = rangeContains;
  global.criteriaStructuredMarkTotal = criteriaStructuredMarkTotal;
  global.renderCriteriaUsePreview = renderCriteriaUsePreview;
})(typeof window !== 'undefined' ? window : this);
