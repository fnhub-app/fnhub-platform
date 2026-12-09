/*
 * batch-mr.js - Batch Maintenance Request importer
 *
 * Upload or paste an inspection/assessment schedule (CSV, text, digital PDF, or
 * a scanned image), let the AI extract + clean the rows, match each row to a
 * housing unit (by civic address, falling back to resident name), review in a
 * preview table, then create one DRAFT Maintenance Request (SOW) per selected
 * unit - all assigned to a chosen contractor.
 *
 * - Nothing is created until the user confirms in the preview.
 * - MRs are created as DRAFTS (approval_status ''), so none enter the approval
 *   queue or fire notifications until staff open and submit each one.
 * - OCR / structuring is done by the `schedule-ocr` edge function (Claude), so
 *   messy scans and OCR noise ("6 PIex", "Echurn", "yacant") are cleaned before
 *   matching. Digital PDFs send their text layer; image scans send page images.
 *
 * Self-injecting modal (mirrors the TIC / reno-questionnaire pattern): just load
 * this script; call window.openBatchMrModal() to open. No markup needed.
 *
 * Load order: after shared-data.js / housing-modals-sow.js (uses nextProjectNumber,
 * upsertSowInList, sbSyncContractorWorkOrder, normNameKey, clfnSearchSelect).
 */
(function () {
  'use strict';

  var PDFJS_URL    = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
  var PDFJS_WORKER = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  var _pdfjsPromise = null;

  // Working state for the open importer session.
  var _rows = [];            // [{address,resident,date,assessor,day,group, unitId, how, picked}]
  var _unitLabelById = {};   // id -> "num street"
  var _unitIdByLabel = {};   // "num street" -> id (deduped)

  function _esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function _toast(msg, opts) { if (typeof showToast === 'function') showToast(msg, opts || {}); }
  function _units() { return (typeof housingUnits !== 'undefined' && housingUnits) ? housingUnits : (window.housingUnits || []); }
  function _contractors() { return window._contractors || []; }

  function _loadPdfjs() {
    if (window.pdfjsLib) return Promise.resolve();
    if (_pdfjsPromise) return _pdfjsPromise;
    _pdfjsPromise = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = PDFJS_URL;
      s.onload = function () {
        try { window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER; } catch (e) {}
        resolve();
      };
      s.onerror = function () { _pdfjsPromise = null; reject(new Error('PDF library failed to load (offline?)')); };
      document.head.appendChild(s);
    });
    return _pdfjsPromise;
  }

  // ---- Address / name matching -------------------------------------------------
  // Pull a house number (+ optional unit letter, allowing a space: "36 A" -> "36a")
  // and the first distinctive street word, OCR/suffix-normalized.
  function _addrParts(s) {
    s = String(s || '').toLowerCase();
    var m = s.match(/^\s*(\d+)\s*([a-z])?\b/);
    var num = m ? (m[1] + (m[2] || '')) : '';
    var rest = s.replace(/^\s*\d+\s*[a-z]?\b/, '')
      .replace(/unit\s*\d+\s*(\(of\s*\d+\))?/g, ' ')
      .replace(/[^a-z\s]/g, ' ')
      .replace(/\b(road|rd|street|st|lane|ln|cres|crescent|drive|dr|ave|avenue|blvd|way)\b/g, ' ')
      .trim();
    var street = rest.split(/\s+/)[0] || '';
    return { num: num, street: street };
  }
  function _nameKey(s) {
    if (typeof window.normNameKey === 'function') return window.normNameKey(s);
    return String(s || '').toLowerCase().replace(/[^a-z]/g, '');
  }
  function _isVacant(resident) {
    var r = String(resident || '').toLowerCase().replace(/[^a-z]/g, '');
    return r === '' || r === 'vacant';
  }

  // Match a parsed row to a unit. Returns {unitId, how} or {unitId:'', how:''}.
  function _matchRow(row) {
    var units = _units();
    var rp = _addrParts(row.address);
    // 1) address match: same house number + street word (either a prefix of the other)
    if (rp.num && rp.street) {
      for (var i = 0; i < units.length; i++) {
        var u = units[i];
        if (!u) continue;
        var up = _addrParts((u.num || '') + ' ' + (u.street || ''));
        if (up.num && up.num === rp.num && up.street &&
          (up.street === rp.street || up.street.indexOf(rp.street) === 0 || rp.street.indexOf(up.street) === 0)) {
          return { unitId: u.id, how: 'address' };
        }
      }
    }
    // 2) resident-name fallback (skip vacant / blank)
    if (!_isVacant(row.resident)) {
      var rk = _nameKey(row.resident);
      if (rk) {
        for (var j = 0; j < units.length; j++) {
          var u2 = units[j];
          if (u2 && u2.assignedName && _nameKey(u2.assignedName) === rk) {
            return { unitId: u2.id, how: 'name' };
          }
        }
      }
    }
    return { unitId: '', how: '' };
  }

  function _buildUnitIndex() {
    _unitLabelById = {};
    _unitIdByLabel = {};
    var units = _units();
    units.forEach(function (u) {
      if (!u) return;
      var base = ((u.num || '') + ' ' + (u.street || '')).trim() || u.id;
      var label = base;
      // De-duplicate labels so the datalist resolve is unambiguous.
      if (_unitIdByLabel[label] && _unitIdByLabel[label] !== u.id) label = base + ' [' + u.id + ']';
      _unitLabelById[u.id] = label;
      _unitIdByLabel[label] = u.id;
    });
  }

  // ---- Ingest: file/paste -> {text} or {images} -> schedule-ocr ---------------
  function _readFileText(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result || '')); };
      r.onerror = function () { reject(new Error('Could not read ' + file.name)); };
      r.readAsText(file);
    });
  }
  function _readFileDataUrl(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(String(r.result || '')); };
      r.onerror = function () { reject(new Error('Could not read ' + file.name)); };
      r.readAsDataURL(file);
    });
  }
  function _dataUrlToImage(dataUrl) {
    var m = /^data:([^;]+);base64,(.*)$/.exec(dataUrl || '');
    if (!m) return null;
    return { media_type: m[1], data: m[2] };
  }

  // Extract text from a PDF; if it has (almost) no text layer, render its pages
  // to JPEG images for the vision path. Returns {text} or {images}.
  function _pdfToPayload(file) {
    return _readFileArrayBuffer(file).then(function (buf) {
      return _loadPdfjs().then(function () {
        return window.pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
      }).then(function (doc) {
        var pageNos = [];
        for (var p = 1; p <= Math.min(doc.numPages, 12); p++) pageNos.push(p);
        // First try the text layer.
        return Promise.all(pageNos.map(function (n) {
          return doc.getPage(n).then(function (pg) {
            return pg.getTextContent().then(function (tc) {
              return (tc.items || []).map(function (it) { return it.str; }).join(' ');
            });
          });
        })).then(function (texts) {
          var joined = texts.join('\n').replace(/\s+\n/g, '\n').trim();
          if (joined.replace(/\s/g, '').length >= 120) return { text: joined };
          // No usable text layer -> render pages to images (vision path).
          return Promise.all(pageNos.map(function (n) {
            return doc.getPage(n).then(function (pg) {
              var viewport = pg.getViewport({ scale: 2 });
              var canvas = document.createElement('canvas');
              canvas.width = viewport.width; canvas.height = viewport.height;
              var ctx = canvas.getContext('2d');
              return pg.render({ canvasContext: ctx, viewport: viewport }).promise.then(function () {
                var img = _dataUrlToImage(canvas.toDataURL('image/jpeg', 0.82));
                return img;
              });
            });
          })).then(function (imgs) { return { images: imgs.filter(Boolean) }; });
        });
      });
    });
  }
  function _readFileArrayBuffer(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () { resolve(r.result); };
      r.onerror = function () { reject(new Error('Could not read ' + file.name)); };
      r.readAsArrayBuffer(file);
    });
  }

  function _ingestToPayload(file, pastedText) {
    if (pastedText && pastedText.trim()) return Promise.resolve({ text: pastedText.trim() });
    if (!file) return Promise.reject(new Error('Choose a file or paste the schedule text.'));
    var name = (file.name || '').toLowerCase();
    if (/\.(csv|txt|tsv)$/.test(name) || file.type === 'text/csv' || file.type === 'text/plain') {
      return _readFileText(file).then(function (t) { return { text: t }; });
    }
    if (/\.pdf$/.test(name) || file.type === 'application/pdf') {
      return _pdfToPayload(file);
    }
    if (/^image\//.test(file.type) || /\.(png|jpe?g|webp|gif)$/.test(name)) {
      return _readFileDataUrl(file).then(function (du) {
        var img = _dataUrlToImage(du);
        if (!img) throw new Error('Unsupported image.');
        return { images: [img] };
      });
    }
    // Fallback: try to read as text.
    return _readFileText(file).then(function (t) { return { text: t }; });
  }

  function _callOcr(payload) {
    var token = (window.HOUSING_SESSION && HOUSING_SESSION.accessToken) || '';
    if (!token) return Promise.reject(new Error('You must be signed in.'));
    var url = (window.SUPABASE_URL || '') + '/functions/v1/schedule-ocr';
    return fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': 'Bearer ' + token,
        'apikey': window.SUPABASE_ANON || ''
      },
      body: JSON.stringify(payload)
    }).then(function (r) {
      return r.json().then(function (j) {
        if (!r.ok) throw new Error((j && (j.error || j.detail)) || ('HTTP ' + r.status));
        return (j && j.rows) || [];
      });
    });
  }

  // ---- UI ----------------------------------------------------------------------
  function _ensureModal() {
    if (document.getElementById('batchMrModal')) return;
    var wrap = document.createElement('div');
    wrap.id = 'batchMrModal';
    wrap.className = 'modal-overlay modal-overlay-centered';
    wrap.innerHTML =
      '<div class="tic-shell" style="max-width:1000px;">' +
        '<div class="tic-hero">' +
          '<div class="tic-hero-main">' +
            '<div class="lbl-uppercase-sm">Operations</div>' +
            '<h2 class="tic-name">Batch Maintenance Requests</h2>' +
            '<div class="tic-hero-sub">Import a schedule and create one draft request per unit.</div>' +
          '</div>' +
          '<button type="button" class="tic-close-btn" onclick="closeBatchMrModal()" aria-label="Close">✕</button>' +
        '</div>' +
        '<div class="tic-body">' +
          '<div id="bmr_step_upload">' +
            '<div class="tic-section-h">1 &middot; Upload or paste the schedule</div>' +
            '<div class="f" style="margin:10px 0;">' +
              '<label class="btn btn-ghost" style="cursor:pointer;display:inline-block;">' +
                'Choose file (CSV, PDF, image)' +
                '<input type="file" id="bmr_file" accept=".csv,.txt,.tsv,.pdf,image/*" style="display:none;"/>' +
              '</label> ' +
              '<span id="bmr_file_status" class="txt-xs-muted"></span>' +
            '</div>' +
            '<div class="f">' +
              '<label>Or paste rows (address, resident, date&hellip;)</label>' +
              '<textarea id="bmr_paste" rows="5" placeholder="Paste the schedule here…" style="width:100%;font-family:var(--sans);"></textarea>' +
            '</div>' +
            '<div style="margin-top:10px;">' +
              '<button type="button" class="btn btn-primary" id="bmr_parse_btn" onclick="_bmrParse()">Read schedule &rarr;</button>' +
              '<span id="bmr_parse_status" class="txt-xs-muted" style="margin-left:10px;"></span>' +
            '</div>' +
            '<div id="bmr_existing_drafts" style="margin-top:16px;"></div>' +
          '</div>' +
          '<div id="bmr_step_preview" style="display:none;">' +
            '<div class="tic-section-h">2 &middot; Review &amp; match</div>' +
            '<div class="flex-gap8 flex-wrap" style="margin:8px 0;align-items:flex-end;">' +
              '<div class="f" style="min-width:240px;"><label>Assign all to contractor</label>' +
                '<select id="bmr_contractor" style="width:100%;"></select></div>' +
              '<div class="f" style="min-width:200px;"><label>Category</label>' +
                '<input type="text" id="bmr_category" value="Other" readonly style="width:100%;background:var(--surface);"/></div>' +
              '<label class="txt-xs-muted" style="display:flex;align-items:center;gap:6px;padding-bottom:9px;cursor:pointer;"><input type="checkbox" id="bmr_submit_now" style="accent-color:var(--yellow);"/> Submit immediately (skip draft — send to the approval queue)</label>' +
            '</div>' +
            '<div id="bmr_counts" class="txt-xs-muted" style="margin:6px 0;"></div>' +
            '<div class="std-scroll" style="max-height:46vh;overflow:auto;">' +
              '<table class="std-table" style="width:100%;"><thead><tr>' +
                '<th style="width:30px;"><input type="checkbox" id="bmr_all" onchange="_bmrToggleAll(this)"/></th>' +
                '<th>From schedule</th><th>Matched unit</th><th>Resident</th><th>Date</th><th>Match</th>' +
              '</tr></thead><tbody id="bmr_tbody"></tbody></table>' +
            '</div>' +
            '<datalist id="bmr_units_dl"></datalist>' +
          '</div>' +
        '</div>' +
        '<div class="tic-footer">' +
          '<span id="bmr_saved_indicator" class="txt-xs-muted"></span>' +
          '<span class="tic-footer-spacer"></span>' +
          '<button type="button" class="btn btn-ghost" id="bmr_back_btn" style="display:none;" onclick="_bmrBack()">← Back</button>' +
          '<button type="button" class="btn btn-ghost" onclick="closeBatchMrModal()">Cancel</button>' +
          '<button type="button" class="btn btn-primary" id="bmr_create_btn" style="display:none;" onclick="_bmrCreate()">Create draft requests</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(wrap);
    var fi = document.getElementById('bmr_file');
    if (fi) fi.addEventListener('change', _bmrOnFile);
  }

  function _bmrOnFile() {
    var fi = document.getElementById('bmr_file');
    var st = document.getElementById('bmr_file_status');
    if (fi && fi.files && fi.files[0] && st) st.textContent = fi.files[0].name + ' selected.';
  }

  function _populateContractors() {
    var sel = document.getElementById('bmr_contractor');
    if (!sel) return;
    var cts = _contractors().slice().sort(function (a, b) {
      return String(a.name || '').localeCompare(String(b.name || ''));
    });
    var html = '<option value="">— choose a contractor —</option>';
    var dillonId = '';
    cts.forEach(function (c) {
      if (!c || !c.id) return;
      if (!dillonId && /dillon/i.test(c.name || '')) dillonId = c.id;
      var trade = c.trade ? (' — ' + c.trade) : '';
      html += '<option value="' + _esc(c.id) + '">' + _esc(c.name || '(unnamed)') + _esc(trade) + '</option>';
    });
    sel.innerHTML = html;
    if (dillonId) sel.value = dillonId;
  }

  window.openBatchMrModal = function () {
    _ensureModal();
    _rows = [];
    document.getElementById('bmr_step_upload').style.display = '';
    document.getElementById('bmr_step_preview').style.display = 'none';
    document.getElementById('bmr_create_btn').style.display = 'none';
    document.getElementById('bmr_back_btn').style.display = 'none';
    var ps = document.getElementById('bmr_parse_status'); if (ps) ps.textContent = '';
    var fs = document.getElementById('bmr_file_status'); if (fs) fs.textContent = '';
    var pa = document.getElementById('bmr_paste'); if (pa) pa.value = '';
    _bmrRenderExistingDrafts();
    document.getElementById('batchMrModal').classList.add('is-open');
  };
  window.closeBatchMrModal = function () {
    var m = document.getElementById('batchMrModal'); if (m) m.classList.remove('is-open');
  };
  window._bmrBack = function () {
    document.getElementById('bmr_step_upload').style.display = '';
    document.getElementById('bmr_step_preview').style.display = 'none';
    document.getElementById('bmr_create_btn').style.display = 'none';
    document.getElementById('bmr_back_btn').style.display = 'none';
  };

  window._bmrParse = function () {
    var btn = document.getElementById('bmr_parse_btn');
    var status = document.getElementById('bmr_parse_status');
    var file = (document.getElementById('bmr_file') || {}).files;
    file = file && file[0];
    var pasted = (document.getElementById('bmr_paste') || {}).value || '';
    if (!file && !pasted.trim()) { _toast('Choose a file or paste the schedule text.', { type: 'error' }); return; }
    if (btn) { btn.disabled = true; }
    if (status) status.textContent = 'Reading…';
    _ingestToPayload(file, pasted)
      .then(function (payload) {
        if (status) status.textContent = (payload.images ? 'Reading scan with AI…' : 'Extracting rows with AI…');
        return _callOcr(payload);
      })
      .then(function (rows) {
        if (!rows || !rows.length) { throw new Error('No rows found in that file.'); }
        _buildUnitIndex();
        _rows = rows.map(function (r) {
          var m = _matchRow(r);
          return {
            address: r.address || '', resident: r.resident || '', date: r.date || '',
            assessor: r.assessor || '', day: r.day || '', group: r.group || 'primary',
            unitId: m.unitId, how: m.how,
            picked: !!m.unitId   // default-select every matched row (incl. vacant units)
          };
        });
        _renderPreview();
        if (status) status.textContent = '';
      })
      .catch(function (e) {
        if (status) status.textContent = '';
        _toast('Could not read the schedule: ' + (e && e.message ? e.message : e), { type: 'error' });
      })
      .then(function () { if (btn) btn.disabled = false; });
  };

  function _renderPreview() {
    document.getElementById('bmr_step_upload').style.display = 'none';
    document.getElementById('bmr_step_preview').style.display = '';
    document.getElementById('bmr_create_btn').style.display = '';
    document.getElementById('bmr_back_btn').style.display = '';
    _populateContractors();
    // datalist of unit labels
    var dl = document.getElementById('bmr_units_dl');
    if (dl) {
      dl.innerHTML = Object.keys(_unitIdByLabel).map(function (lbl) {
        return '<option value="' + _esc(lbl) + '"></option>';
      }).join('');
    }
    var tb = document.getElementById('bmr_tbody');
    tb.innerHTML = _rows.map(function (r, i) {
      var lbl = r.unitId ? (_unitLabelById[r.unitId] || '') : '';
      var badge = r.how === 'address' ? '<span class="pill" style="background:var(--success-bg);color:var(--success);">address</span>'
        : r.how === 'name' ? '<span class="pill" style="background:var(--info-blue-bg);color:var(--info-blue);">by name</span>'
        : '<span class="pill" style="background:var(--warn-amber-bg);color:var(--warn-amber-text);">no match</span>';
      var vac = _isVacant(r.resident) ? ' <span class="txt-xs-muted">(vacant)</span>' : '';
      var sub = (r.group === 'backup' ? '<span class="txt-xs-muted">back-up</span> ' : '')
        + (r.assessor ? '<span class="txt-xs-muted">' + _esc(r.assessor) + '</span>' : '');
      return '<tr>' +
        '<td><input type="checkbox" class="bmr-pick" data-i="' + i + '"' + (r.picked ? ' checked' : '') + ' onchange="_bmrPick(' + i + ',this.checked)"/></td>' +
        '<td><div style="font-weight:600;">' + _esc(r.address || '(no address)') + '</div><div>' + sub + '</div></td>' +
        '<td><input type="text" class="bmr-unit-in" list="bmr_units_dl" data-i="' + i + '" value="' + _esc(lbl) + '" placeholder="search unit…" style="width:100%;" onchange="_bmrSetUnit(' + i + ',this.value)"/></td>' +
        '<td>' + _esc(r.resident || '') + vac + '</td>' +
        '<td>' + _esc(r.date || '') + '</td>' +
        '<td>' + badge + '</td>' +
      '</tr>';
    }).join('');
    _updateCounts();
  }

  function _updateCounts() {
    var matched = 0, picked = 0, nomatch = 0;
    _rows.forEach(function (r) {
      if (r.unitId) matched++; else nomatch++;
      if (r.picked && r.unitId) picked++;
    });
    var el = document.getElementById('bmr_counts');
    if (el) el.innerHTML = _rows.length + ' rows &middot; <strong>' + matched + '</strong> matched &middot; '
      + nomatch + ' unmatched &middot; <strong>' + picked + '</strong> selected to create';
    var btn = document.getElementById('bmr_create_btn');
    if (btn) btn.textContent = 'Create ' + picked + ' draft request' + (picked === 1 ? '' : 's');
  }

  window._bmrPick = function (i, on) { if (_rows[i]) { _rows[i].picked = !!on; } _updateCounts(); };
  window._bmrToggleAll = function (cb) {
    var on = !!(cb && cb.checked);
    _rows.forEach(function (r) { r.picked = on && !!r.unitId; });
    document.querySelectorAll('.bmr-pick').forEach(function (el) {
      var i = parseInt(el.getAttribute('data-i'), 10);
      el.checked = _rows[i] && _rows[i].picked;
    });
    _updateCounts();
  };
  window._bmrSetUnit = function (i, label) {
    if (!_rows[i]) return;
    var id = _unitIdByLabel[(label || '').trim()] || '';
    _rows[i].unitId = id;
    _rows[i].how = id ? 'manual' : '';
    if (id) _rows[i].picked = true;
    _updateCounts();
  };

  // ---- Create ------------------------------------------------------------------
  function _buildSow(unit, row, ct, submitNow) {
    var pn = (typeof nextProjectNumber === 'function') ? nextProjectNumber(unit.id) : ('SOW-' + new Date().getFullYear() + '-01');
    var today = new Date().toISOString().slice(0, 10);
    var who = (window.HOUSING_SESSION && (HOUSING_SESSION.name || HOUSING_SESSION.email)) || '';
    var note = 'Mould inspection / assessment' + (ct && ct.name ? ' - ' + ct.name : '')
      + (row.date ? '. Scheduled ' + row.date : '')
      + (row.assessor ? '. Assessor: ' + row.assessor : '')
      + '. Imported from assessment schedule.';
    return {
      unitId: unit.id,
      address: ((unit.num || '') + ' ' + (unit.street || '')).trim(),
      date: today,
      tenantName: unit.assignedName || (row.resident && !_isVacant(row.resident) ? row.resident : ''),
      preparedBy: who,
      contractor: (ct && ct.name) || '',
      contractorId: (ct && ct.id) || '',
      assignedTeam: 'contractor',
      assignedTo: '', assignedToName: '',
      poNumber: '',
      requestSource: 'Assessment schedule (batch import)',
      sourceContact: row.assessor || '',
      condition: '', fundSource: '', totalCost: '',
      startDate: '', endDate: row.date || '',
      notes: note,
      hmName: '', hmDate: '', edName: '', edDate: '',
      tenantSig: { name: '', date: '', image: '' },
      staffSig: { name: '', date: '', image: '' },
      mold: true, asbestos: false, electrical: false, structural: false, plumbing: false, fire: false,
      rentArrears: false, tenantDamage: false, negligence: false, vandalism: false, policeReport: false,
      accountabilityNotes: '',
      items: [{ category: 'Other', description: 'Mould inspection / assessment', cost: '', quote: '' }],
      files: [],
      workOrder: null,
      savedAt: new Date().toISOString(),
      project_number: pn,
      created_at: today,
      amount: 0,
      // '' = draft (stays out of the approval queue); 'submitted' = enters the
      // "Renovations Waiting Approval" queue for HM/ED sign-off.
      approval_status: submitNow ? 'submitted' : ''
    };
  }

  window._bmrCreate = function () {
    var ctId = (document.getElementById('bmr_contractor') || {}).value || '';
    var ct = _contractors().find(function (c) { return c && c.id === ctId; }) || null;
    var sel = _rows.filter(function (r) { return r.picked && r.unitId; });
    if (!sel.length) { _toast('Select at least one matched row to create.', { type: 'error' }); return; }
    if (!ct) { _toast('Choose the contractor to assign these to.', { type: 'error' }); return; }

    var submitNow = !!(document.getElementById('bmr_submit_now') || {}).checked;
    var proceed = function () {
      if (typeof upsertSowInList !== 'function') { _toast('Maintenance Request engine not loaded on this page.', { type: 'error' }); return; }
      var units = _units();
      var made = 0, failed = 0;
      sel.forEach(function (r) {
        var unit = units.find(function (u) { return u && u.id === r.unitId; });
        if (!unit) { failed++; return; }
        try {
          var sow = _buildSow(unit, r, ct, submitNow);
          upsertSowInList(unit.id, sow);
          // A draft stays out of the contractor portal; a submitted request syncs
          // the contractor_work_orders projection just like a normal submit does.
          if (submitNow && typeof window.sbSyncContractorWorkOrder === 'function') {
            try { window.sbSyncContractorWorkOrder(sow, unit); } catch (e) {}
          }
          if (typeof auditEntry === 'function') {
            auditEntry('SOW:' + unit.id, submitNow ? 'sow_submitted' : 'sow_created',
              'Batch mould-inspection request ' + sow.project_number + ' (contractor: ' + (ct.name || '') + (submitNow ? '; submitted' : '; draft') + ')',
              window.currentRole || 'staff');
          }
          made++;
        } catch (e) { failed++; }
      });
      if (typeof renderWorklist === 'function' && document.getElementById('worklist_body')) renderWorklist();
      if (typeof renderInventoryView === 'function' && document.getElementById('inventoryView')) renderInventoryView();
      _toast('Created ' + made + (submitNow ? ' Maintenance Request' : ' draft Maintenance Request') + (made === 1 ? '' : 's')
        + (submitNow ? ' and sent them to the approval queue' : '')
        + (failed ? ' (' + failed + ' could not be created)' : '') + '.', { type: failed ? 'error' : 'info' });
      window.closeBatchMrModal();
    };

    _bmrDoCreate(submitNow, sel, ct, proceed);
  };

  // ---- Bulk-submit requests this importer already created as drafts ------------
  // Precisely targets ONLY the importer's own drafts (via the requestSource
  // marker), so it never touches unrelated hand-made drafts.
  var _BMR_SOURCE = 'Assessment schedule (batch import)';
  function _bmrFindMyBatchDrafts() {
    var out = [];
    var cache = window._sowCache || {};
    Object.keys(cache).forEach(function (uid) {
      var list = (typeof getUnitSowList === 'function') ? getUnitSowList(uid) : [];
      list.forEach(function (sow) {
        if (!sow || sow.archived || sow.cancelled) return;
        var st = sow.approval_status || '';
        if (st !== '' && st !== 'draft') return;
        if ((sow.requestSource || '') !== _BMR_SOURCE) return;
        out.push({ uid: uid, sow: sow });
      });
    });
    return out;
  }
  function _bmrRenderExistingDrafts() {
    var mount = document.getElementById('bmr_existing_drafts');
    if (!mount) return;
    var found = _bmrFindMyBatchDrafts();
    if (!found.length) { mount.innerHTML = ''; return; }
    var n = found.length;
    mount.innerHTML =
      '<div class="tic-section-h" style="margin-top:4px;">Already imported</div>' +
      '<div class="txt-xs-muted" style="margin:8px 0;">You have <strong>' + n + '</strong> batch-imported draft request' + (n === 1 ? '' : 's') +
        ' not yet submitted. Submit them to send them to the approval queue for sign-off.</div>' +
      '<button type="button" class="btn btn-ghost" onclick="_bmrSubmitExistingDrafts()">⏫ Submit ' + n + ' draft' + (n === 1 ? '' : 's') + ' to the approval queue</button>';
  }
  window._bmrSubmitExistingDrafts = function () {
    var found = _bmrFindMyBatchDrafts();
    if (!found.length) { _toast('No batch-imported draft requests to submit.', { type: 'info' }); return; }
    var go = function () {
      var units = _units(), n = 0;
      found.forEach(function (f) {
        try {
          f.sow.approval_status = 'submitted';
          upsertSowInList(f.uid, f.sow);
          if (typeof window.sbSyncContractorWorkOrder === 'function') {
            var unit = units.find(function (u) { return u && u.id === f.uid; });
            try { window.sbSyncContractorWorkOrder(f.sow, unit || null); } catch (e) {}
          }
          if (typeof auditEntry === 'function') {
            auditEntry('SOW:' + f.uid, 'sow_submitted',
              'Batch submit of imported mould-inspection request ' + (f.sow.project_number || ''),
              window.currentRole || 'staff');
          }
          n++;
        } catch (e) {}
      });
      if (typeof renderWorklist === 'function' && document.getElementById('worklist_body')) renderWorklist();
      _toast('Submitted ' + n + ' request' + (n === 1 ? '' : 's') + ' to the approval queue.', { type: 'info' });
      window.closeBatchMrModal();
    };
    if (typeof showConfirm === 'function') {
      showConfirm({
        title: 'Submit imported drafts?',
        message: 'Submit <strong>' + found.length + '</strong> batch-imported draft Maintenance Request' + (found.length === 1 ? '' : 's') +
          ' into the approval queue for sign-off? (These are the requests this importer created.)',
        confirmText: 'Submit all'
      }).then(function (ok) { if (ok) go(); });
    } else { go(); }
  };

  function _bmrDoCreate(submitNow, sel, ct, proceed) {
    if (typeof showConfirm === 'function') {
      showConfirm({
        title: submitNow ? 'Create & submit requests?' : 'Create draft requests?',
        message: 'Create ' + sel.length + ' Maintenance Request' + (sel.length === 1 ? '' : 's')
          + ', each assigned to ' + _esc(ct.name || 'the contractor') + '. '
          + (submitNow
            ? 'They will be <strong>submitted</strong> straight into the approval queue for sign-off.'
            : 'They will be <strong>drafts</strong> - nothing enters approval or notifies anyone until you submit each one.'),
        confirmText: submitNow ? 'Create & submit' : 'Create drafts'
      }).then(function (ok) { if (ok) proceed(); });
    } else {
      proceed();
    }
  };
})();
