/* ============================================================
 * funding-init.js - Funding module (Phase FN 1: foundation)
 * Program picker, funding applications, and the nation profile of
 * answers reused on every application.
 *
 * Program facts are maintained on the public website and arrive through the
 * funding-programs Edge Function; never copy them into this file. Programs the
 * app can fill in plug in through window.FUNDING_FORMS[<program id>] (RRAP is
 * funding-rrap.js); every other program is tracking only, so the UI must not
 * claim more.
 * After approval, every application is tracked on the Tracking tab: submitted,
 * then awarded, declined or withdrawn (data.tracking). An award can be added to a
 * Capital Project as a grant.
 * All buttons use data-fund="<action>" with one delegated handler.
 * ============================================================ */

'use strict';

(function () {
  var MODULE_KEY = 'funding';
  var READ_ROLES = ['ed', 'super_user', 'housing_manager', 'housing_employee_l2', 'cfo', 'finance_l1'];
  var CACHE_KEY  = 'funding_catalogue_v1';   // public program facts only

  var GROUPS = {
    federal: 'Federal', provincial: 'Provincial / territorial', 'private': 'Private and Indigenous-led',
    infrastructure: 'Infrastructure', capacity: 'Capacity'
  };
  var USES = { build: 'Build homes', repair: 'Repair homes', borrow: 'Borrow', plan: 'Plan', infrastructure: 'Infrastructure', capacity: 'Capacity' };
  var REGIONS = {
    AB: 'Alberta', BC: 'British Columbia', MB: 'Manitoba', NB: 'New Brunswick', NL: 'Newfoundland and Labrador',
    NS: 'Nova Scotia', NT: 'Northwest Territories', NU: 'Nunavut', ON: 'Ontario', PE: 'Prince Edward Island',
    QC: 'Quebec', SK: 'Saskatchewan', YT: 'Yukon'
  };
  var STATUS = {
    draft: 'Draft', in_review: 'In review', approved: 'Approved to submit', submitted: 'Submitted',
    awarded: 'Awarded', declined: 'Declined', withdrawn: 'Withdrawn'
  };

  var SENT = ['submitted', 'awarded', 'declined', 'withdrawn'];   // the funder has it

  var PROFILE_SECTIONS = [
    { title: 'Your Nation', fields: [
      { k: 'legalName', label: 'Legal name' },
      { k: 'bandNumber', label: 'Band number' },
      { k: 'businessNumber', label: 'Business number (CRA)' },
      { k: 'province', label: 'Province or territory', type: 'region' },
      { k: 'mailingAddress', label: 'Mailing address', wide: true },
      { k: 'website', label: 'Website' },
      { k: 'tribalCouncil', label: 'Tribal council' }
    ] },
    { title: 'Community', fields: [
      { k: 'populationOnReserve', label: 'Members living on reserve', type: 'number' },
      { k: 'populationTotal', label: 'Total registered members', type: 'number' },
      { k: 'populationAsOf', label: 'Population as of', type: 'date' },
      { k: 'remote', label: 'Northern or remote community', type: 'select', opts: ['Yes', 'No', 'Not sure'] },
      { k: 'access', label: 'How materials reach the community', hint: 'For example: all-season road, winter road, air only' }
    ] },
    { title: 'People', fields: [
      { k: 'contactName', label: 'Main funding contact' },
      { k: 'contactTitle', label: 'Contact position' },
      { k: 'contactEmail', label: 'Contact email', type: 'email' },
      { k: 'contactPhone', label: 'Contact phone', type: 'tel' },
      { k: 'signer1Name', label: 'Signing officer 1' },
      { k: 'signer1Title', label: 'Signing officer 1 position' },
      { k: 'signer2Name', label: 'Signing officer 2' },
      { k: 'signer2Title', label: 'Signing officer 2 position' }
    ] }
  ];

  var S = {
    tab: 'programs', catalogue: null, catalogueNote: '', catalogueError: '',
    apps: [], appsError: '', profile: {}, profileError: '', profileLoaded: false,
    filters: { q: '', region: '', use: '', group: '' },
    openApp: null, form: null, formTab: 'details', dirty: false, profileDirty: false, busy: false,
    trackDirty: false, dates: [], projects: null   // Tracking tab
  };

  // ---- helpers --------------------------------------------------------------
  function el(id) { return document.getElementById(id); }
  function esc(v) { return escapeHtml(v == null ? '' : String(v)); }
  function headers(extra) {
    return Object.assign({}, window.HOUSING_HEADERS || {}, { 'Content-Type': 'application/json' }, extra || {});
  }
  function me() { return (window.HOUSING_SESSION && HOUSING_SESSION.email) || ''; }
  // The shared message box sits behind open cards, so while a card is open the
  // message shows inside it, above the buttons. Errors stay until closed.
  function toast(msg, type) {
    var foot = document.querySelector('#fundModal.is-open .tic-footer');
    if (!foot) { if (typeof showToast === 'function') showToast(msg, { type: type || 'info' }); return; }
    var old = el('fund_msg'), bad = type === 'error', box = document.createElement('div');
    if (old) old.remove();
    box.id = 'fund_msg'; box.className = 'fund-msg' + (bad ? ' is-error' : '');
    box.innerHTML = '<span></span><button type="button" class="clfn-msg-x" data-fund="msg-close" aria-label="Dismiss">&times;</button>';
    box.setAttribute('role', bad ? 'alert' : 'status');
    foot.parentNode.insertBefore(box, foot);
    box.firstChild.textContent = msg;
    if (!bad) setTimeout(function () { box.remove(); }, 6000);
  }
  function audit(id, action, detail) { if (typeof auditEntry === 'function') auditEntry(id, action, detail, window.currentRole); }
  function canManage() { return APPROVAL_AUTHORITY.can('manageFunding', window.currentRole || ''); }
  function canApprove() { return APPROVAL_AUTHORITY.can('approveFunding', window.currentRole || ''); }
  function formFor(programId) { return (window.FUNDING_FORMS || {})[programId] || null; }
  function role() { return CLFN_PERMS.normalizeRole(window.currentRole || ''); }
  function canRead() {
    return READ_ROLES.indexOf(role()) !== -1 && (typeof canUseFeature !== 'function' || canUseFeature('funding'));
  }
  function safeUrl(u) { return /^https:\/\//i.test(String(u || '')) ? String(u) : ''; }
  function link(u, text) {
    var safe = safeUrl(u);
    return safe ? '<a href="' + esc(safe) + '" target="_blank" rel="noopener noreferrer">' + esc(text) + '</a>' : esc(text);
  }
  function fmtDate(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || '');
    return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-CA', { year: 'numeric', month: 'short', day: 'numeric' }) : '';
  }
  function today() {
    return isoDate(new Date());
  }
  function isoDate(d) {
    return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
  }
  function regionCode(v) {
    v = String(v || '').trim();
    if (REGIONS[v.toUpperCase()]) return v.toUpperCase();
    return Object.keys(REGIONS).find(function (k) { return REGIONS[k].toLowerCase() === v.toLowerCase(); }) || '';
  }
  function options(map, selected, blank) {
    return '<option value="">' + esc(blank) + '</option>' + Object.keys(map).map(function (k) {
      return '<option value="' + esc(k) + '"' + (k === selected ? ' selected' : '') + '>' + esc(map[k]) + '</option>';
    }).join('');
  }
  function program(id) {
    return ((S.catalogue && S.catalogue.programs) || []).find(function (p) { return p.id === id; }) || null;
  }
  function guide(id) { return (S.catalogue && S.catalogue.guides && S.catalogue.guides[id]) || null; }

  // ---- data -----------------------------------------------------------------
  async function rest(path, opts) {
    var r = await fetch(window.SUPABASE_URL + '/rest/v1/' + path, opts || { headers: headers() });
    var txt = await r.text();
    if (!r.ok) {
      var err = /** @type {any} */ (new Error(txt || ('HTTP ' + r.status)));
      err.status = r.status;
      throw err;
    }
    return txt ? JSON.parse(txt) : null;
  }
  // Turn a database error into something a person can act on.
  function explain(e) {
    var msg = String((e && e.message) || '');
    if (/PGRST205|42P01|does not exist|schema cache/i.test(msg)) return 'Funding isn’t fully set up yet. Ask your administrator to run the Funding database update.';
    if ((e && e.status === 403) || /42501|row-level security/i.test(msg)) return 'Your account doesn’t have access to change funding records.';
    return 'Check your connection and try again.';
  }

  async function loadCatalogue() {
    S.catalogueError = ''; S.catalogueNote = '';
    try {
      var r = await fetch(window.SUPABASE_URL + '/functions/v1/funding-programs', { method: 'POST', headers: headers(), body: '{}' });
      if (!r.ok) throw new Error('HTTP ' + r.status);
      var body = await r.json();
      if (!body || !Array.isArray(body.programs) || !body.programs.length) throw new Error('empty list');
      S.catalogue = body;
      try { localStorage.setItem(CACHE_KEY, JSON.stringify(body)); } catch (e) {}
    } catch (e) {
      console.warn('[funding] catalogue:', e);
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem(CACHE_KEY) || 'null'); } catch (_e) {}
      if (saved && Array.isArray(saved.programs) && saved.programs.length) {
        S.catalogue = saved;
        S.catalogueNote = 'The latest list couldn’t be loaded, so this is the copy saved on this device. Check deadlines on the funder’s page.';
      } else {
        S.catalogueError = 'The program list couldn’t be loaded. Check your connection and try again.';
      }
    }
  }
  async function loadApps() {
    try {
      S.apps = await rest('housing_funding_applications?select=*&archived=eq.false&order=created_at.desc&limit=500') || [];
      S.appsError = '';
    } catch (e) { console.warn('[funding] applications:', e); S.appsError = explain(e); }
  }
  async function loadProfile() {
    try {
      var rows = await rest('housing_funding_profile?select=data,updated_by,updated_at&id=eq.1');
      var row = rows && rows[0];
      S.profile = (row && row.data) || {};
      S.profileMeta = row || null;
      S.profileLoaded = true; S.profileError = '';
    } catch (e) { console.warn('[funding] profile:', e); S.profileError = explain(e); }
  }
  // The province isn't a field in Nation settings, so read it from the end of
  // the mailing address ("..., ON  A0A 0A0") when no config value exists.
  function regionFromAddress(addr) {
    var m = /\b([A-Z]{2})\b[\s,]*(?:[A-Z]\d[A-Z][\s-]*\d[A-Z]\d)?[\s,]*(?:Canada)?\s*$/.exec(addr);
    if (m && REGIONS[m[1]]) return m[1];
    return Object.keys(REGIONS).find(function (k) { return addr.toLowerCase().indexOf(REGIONS[k].toLowerCase()) !== -1; }) || '';
  }
  // Answers already kept in Settings. They are shown until someone types a
  // different answer here, and are never copied into the profile, so a later
  // change in Settings carries through.
  function settingsValues() {
    var n = /** @type {any} */ (window.NATION_CONFIG || {}), s = /** @type {any} */ (window._appSettings || {}), o = s.nation_config_override || {};
    if (typeof o === 'string') { try { o = JSON.parse(o) || {}; } catch (e) { o = {}; } }
    var addr = String(n.mailing_address || [n.mailing_po_box, n.province, n.mailing_postal].filter(Boolean).join(', ')).trim().replace(/\s*\n+\s*/g, ', ');
    return {
      legalName: n.display_name || '', bandNumber: String(s.nation_band_number || ''),
      province: regionCode(o.province || n.province) || regionFromAddress(addr),
      mailingAddress: addr, website: n.website || '',
      contactEmail: n.email || n.housing_email || '', contactPhone: n.phone || ''
    };
  }
  function profileValue(k) { return S.profile[k] || settingsValues()[k] || ''; }

  // ---- numbering: FA-YYYY-NN ------------------------------------------------
  // Asks the database for the highest number, because archived applications keep
  // theirs and are not in S.apps.
  async function nextNumber() {
    var prefix = 'FA-' + new Date().getFullYear() + '-';
    var rows = await rest('housing_funding_applications?select=application_number&application_number=like.' + encodeURIComponent(prefix + '*') + '&limit=2000') || [];
    var max = rows.reduce(function (m, r) { return Math.max(m, parseInt(String(r.application_number).slice(prefix.length), 10) || 0); }, 0);
    return prefix + ('0' + (max + 1)).slice(max + 1 > 99 ? -String(max + 1).length : -2);
  }
  async function insertApp(row) {
    for (var attempt = 0; ; attempt++) {
      row.application_number = await nextNumber();
      try {
        return (await rest('housing_funding_applications', { method: 'POST', headers: headers({ Prefer: 'return=representation' }), body: JSON.stringify(row) }))[0];
      } catch (e) {
        if (attempt < 5 && /23505|duplicate/i.test(String(e.message))) continue;   // another device took the number
        throw e;
      }
    }
  }

  // ---- Programs tab ---------------------------------------------------------
  function filteredPrograms() {
    var f = S.filters, q = f.q.trim().toLowerCase();
    return S.catalogue.programs.filter(function (p) {
      var regions = p.regions || [];
      if (f.region && regions.indexOf('all') === -1 && regions.indexOf(f.region) === -1) return false;
      if (f.use && (p.uses || []).indexOf(f.use) === -1) return false;
      if (f.group && p.group !== f.group) return false;
      return !q || [p.name, p.funder, p.summary].join(' ').toLowerCase().indexOf(q) !== -1;
    });
  }
  function deadlineText(p) {
    if (!p.deadline) return '';
    return (p.deadline < today() ? 'Deadline passed ' : 'Due ') + fmtDate(p.deadline);
  }
  function programCard(p) {
    var due = deadlineText(p);
    return '<button type="button" class="fund-card" data-fund="program" data-id="' + esc(p.id) + '">'
      + '<span class="fund-card-funder">' + esc(p.funder) + '</span>'
      + '<span class="fund-card-name">' + esc(p.name) + '</span>'
      + '<span class="fund-card-sum">' + esc(p.summary) + '</span>'
      + '<span class="fund-pills">'
      +   (formFor(p.id) ? '<span class="fund-pill fund-pill-key">App fills it in</span>' : '')
      +   (p.status ? '<span class="fund-pill">' + esc(p.status) + '</span>' : '')
      +   (due ? '<span class="fund-pill fund-pill-key">' + esc(due) + '</span>' : '')
      + '</span></button>';
  }
  function renderProgramGrid() {
    var grid = el('fund_grid'); if (!grid) return;
    var list = filteredPrograms();
    el('fund_count').textContent = list.length + (list.length === 1 ? ' program' : ' programs')
      + (S.catalogue.updated ? '. List updated ' + fmtDate(S.catalogue.updated) + '.' : '.');
    grid.innerHTML = list.length ? list.map(programCard).join('') : '<p class="fund-note">No programs match these filters.</p>';
  }
  function renderPrograms() {
    var host = el('fund_programs');
    if (!S.catalogue) {
      host.innerHTML = '<div class="fund-warn">' + esc(S.catalogueError || 'Loading programs…') + '</div>'
        + '<button type="button" class="btn btn-primary" data-fund="reload">Try again</button>';
      return;
    }
    var f = S.filters;
    host.innerHTML = (S.catalogueNote ? '<div class="fund-warn">' + esc(S.catalogueNote) + '</div>' : '')
      + '<div class="fund-filters">'
      + '<input class="tic-input" type="search" data-fund-filter="q" aria-label="Search programs" placeholder="Search programs" value="' + esc(f.q) + '"/>'
      + '<select class="tic-input" data-fund-filter="region" aria-label="Province or territory">' + options(REGIONS, f.region, 'All provinces') + '</select>'
      + '<select class="tic-input" data-fund-filter="use" aria-label="What it pays for">' + options(USES, f.use, 'Any use') + '</select>'
      + '<select class="tic-input" data-fund-filter="group" aria-label="Type of funder">' + options(GROUPS, f.group, 'All funders') + '</select>'
      + '</div><p class="fund-note" id="fund_count" aria-live="polite"></p><div class="fund-grid" id="fund_grid"></div>';
    renderProgramGrid();
  }

  // ---- card shell -----------------------------------------------------------
  function openShell(eyebrow, title, sub, body, footer) {
    var m = el('fundModal');
    m.innerHTML = '<div class="tic-shell" role="dialog" aria-modal="true" aria-labelledby="fund_card_title">'
      + '<div class="tic-hero"><div class="tic-hero-main"><div class="lbl-uppercase-sm">' + esc(eyebrow) + '</div>'
      + '<h2 class="tic-name" id="fund_card_title">' + esc(title) + '</h2><div class="tic-hero-sub">' + esc(sub) + '</div></div>'
      + '<button type="button" class="tic-close-btn" data-fund="close" aria-label="Close">✕</button></div>'
      + '<div class="tic-body">' + body + '</div><div class="tic-footer">' + footer + '</div></div>';
    m.classList.add('is-open');
    cardFooter(m.querySelector('.tic-footer'));
    m.querySelector('.tic-close-btn').focus();
  }
  async function closeCard() {
    if (S.openApp && (S.dirty || S.trackDirty) && !await showConfirm({ title: 'Close without saving?', message: 'Your changes to this application haven’t been saved.', confirmText: 'Close without saving', danger: true })) return;
    el('fundModal').classList.remove('is-open');
    el('fundModal').innerHTML = '';
    S.openApp = null; S.form = null; S.dirty = false; S.trackDirty = false;
  }
  function section(title, html) { return html ? '<div class="tic-section"><div class="tic-section-h">' + esc(title) + '</div>' + html + '</div>' : ''; }
  function list(items) { return (items && items.length) ? '<ul class="fund-list">' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : ''; }
  function facts(rows) {
    return '<dl class="fund-facts">' + rows.filter(function (r) { return r[1]; }).map(function (r) {
      return '<dt>' + esc(r[0]) + '</dt><dd>' + esc(r[1]) + '</dd>';
    }).join('') + '</dl>';
  }
  function needHint(n) {
    return n.app ? 'In the app: ' + n.app : (n.other ? 'You’ll need this from: ' + n.other : '');
  }
  function sourceLinks(p, g) {
    var items = [];
    if (safeUrl(p.url)) items.push([p.funder ? p.funder + ': program page' : 'Program page', p.url]);
    ((g && g.sources) || []).forEach(function (s) { if (s && safeUrl(s[1]) && s[1] !== p.url) items.push([s[0], s[1]]); });
    return items.length ? '<ul class="fund-list fund-links">' + items.map(function (s) { return '<li>' + link(s[1], s[0]) + '</li>'; }).join('') + '</ul>' : '';
  }

  function openProgram(id) {
    var p = program(id); if (!p) return;
    var g = guide(id) || {};
    var need = (g.need || []).map(function (n) {
      var hint = needHint(n);
      return '<div class="fund-need"><div>' + esc(n.item) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</div></div>';
    }).join('');
    openShell(p.funder || 'Funding program', p.name, p.summary || '',
      section('At a glance', facts([['Who can apply', g.who || p.who], ['Amount', g.amount || p.amount], ['Where', p.where],
        ['Type', p.kind], ['Status', p.status],
        ['Deadline', deadlineText(p) + (p.deadline && p.deadline_for ? ' (' + p.deadline_for + ')' : '')],
        ['When to apply', g.when], ['How to apply', g.how], ['Last checked', fmtDate(g.checked || p.checked)]]))
      + section('What it covers', list(g.can)) + section('What it doesn’t cover', list(g.cannot))
      + section('What you’ll need', need) + section('Official pages', sourceLinks(p, g)),
      '<button type="button" class="btn btn-ghost" data-fund="close">Close</button><span class="tic-footer-spacer"></span>'
      + (canManage() ? '<button type="button" class="btn btn-primary" data-fund="start" data-id="' + esc(id) + '">Start application</button>' : ''));
  }

  async function startApplication(id) {
    var p = program(id); if (!p || !canManage() || S.busy) return;
    var open = S.apps.filter(function (a) { return a.program_id === id && a.status === 'draft'; })[0];
    if (open && !await showConfirm({
      title: 'Start another application?',
      message: esc(open.application_number) + ' is already a draft for this program.',
      confirmText: 'Start another', cancelText: 'Cancel'
    })) return;
    S.busy = true;
    try {
      var g = guide(id) || {};
      var row = await insertApp({
        program_id: p.id, program_name: p.name, funder: p.funder || null,
        title: p.name + ' ' + new Date().getFullYear(), status: 'draft',
        deadline: (p.deadline && p.deadline >= today()) ? p.deadline : null,
        data: { program: { url: p.url || '', amount: g.amount || p.amount || '', when: g.when || '', checked: g.checked || p.checked || '', need: g.need || [] },
          checklist: {}, contact: profileValue('contactName'), notes: '' },
        created_by: me(), updated_by: me()
      });
      S.apps.unshift(row);
      audit('FUND:' + row.application_number, 'funding_application_created', row.application_number + ': ' + p.name);
      renderApps(); setTab('applications'); openApplication(row.id);
    } catch (e) {
      console.error('[funding] create:', e);
      toast('The application couldn’t be started. ' + explain(e), 'error');
    } finally { S.busy = false; }
  }

  // ---- Applications tab -----------------------------------------------------
  function checklistCount(a) {
    var d = a.data || {}, need = (d.program && d.program.need) || [], c = d.checklist || {};
    return { total: need.length, done: need.filter(function (n) { return c[n.item]; }).length };
  }
  function renderApps() {
    var host = el('fund_applications');
    if (S.appsError) {
      host.innerHTML = '<div class="fund-warn">Applications couldn’t be loaded. ' + esc(S.appsError) + '</div><button type="button" class="btn btn-primary" data-fund="reload">Try again</button>';
      return;
    }
    if (!S.apps.length) {
      host.innerHTML = '<p class="fund-note">No applications yet.' + (canManage() ? ' Pick a program to start one.' : '') + '</p>'
        + '<button type="button" class="btn btn-primary" data-fund="tab" data-tab="programs">Browse programs</button>';
      return;
    }
    host.innerHTML = totalsHtml() + '<div class="std-table-card"><table class="std-table"><thead><tr><th>Number</th><th>Application</th><th>Status</th><th>Next date</th><th>Amount</th><th>Items ready</th></tr></thead><tbody>'
      + S.apps.map(function (a) {
        var c = checklistCount(a), next = nextDate(a), won = a.status === 'awarded' && a.data.tracking.decision.amount;
        return '<tr class="clickable" data-fund="application" data-id="' + esc(a.id) + '">'
          + '<td><button type="button" class="btn btn-ghost btn-sm" data-fund="application" data-id="' + esc(a.id) + '">' + esc(a.application_number) + '</button></td>'
          + '<td><strong>' + esc(a.title) + '</strong><br><span class="fund-saved">' + esc(a.funder || a.program_name) + '</span></td>'
          + '<td><span class="fund-pill' + (a.status === 'awarded' ? ' fund-pill-key' : '') + '">' + esc(STATUS[a.status] || a.status) + '</span></td>'
          + '<td>' + (next ? esc(fmtDate(next.date)) + '<br><span class="fund-saved' + (next.date < today() ? ' fund-late' : '') + '">' + esc(next.what) + (next.date < today() ? ' (past)' : '') + '</span>' : '') + '</td>'
          + '<td>' + (won ? esc(formatCurrency(won)) + '<br><span class="fund-saved">Awarded</span>' : a.amount_requested != null ? esc(formatCurrency(a.amount_requested)) + '<br><span class="fund-saved">Requested</span>' : 'Not set') + '</td>'
          + '<td>' + (c.total ? c.done + ' of ' + c.total : '') + '</td></tr>';
      }).join('') + '</tbody></table></div>';
  }
  // The next thing with a date: the deadline, the funder's decision, then reports.
  function nextDate(a) {
    var t = (a.data && a.data.tracking) || {};
    if (['draft', 'in_review', 'approved'].indexOf(a.status) !== -1) return a.deadline ? { date: a.deadline, what: 'Deadline' } : null;
    if (a.status === 'submitted') return t.submitted && t.submitted.expected ? { date: t.submitted.expected, what: 'Decision expected' } : null;
    if (a.status !== 'awarded') return null;
    var d = (t.dates || []).filter(function (x) { return !x.done; }).sort(function (x, y) { return x.date < y.date ? -1 : 1; })[0];
    return d ? { date: d.date, what: d.what } : null;
  }
  function totalsHtml() {
    function of(list) { return S.apps.filter(function (a) { return list.indexOf(a.status) !== -1; }); }
    function card(label, value, meta) { return '<div class="kpi-card"><div class="kpi-label">' + label + '</div><div class="kpi-value">' + esc(value) + '</div><div class="kpi-meta">' + esc(meta) + '</div></div>'; }
    var soon = new Date(); soon.setDate(soon.getDate() + 30);
    var sent = of(['submitted']), won = of(['awarded']), due = S.apps.map(nextDate).filter(function (d) { return d && d.date <= isoDate(soon); });
    var late = due.filter(function (d) { return d.date < today(); }).length;
    return '<div class="kpi-strip">' + card('Being prepared', of(['draft', 'in_review', 'approved']).length, 'Not sent yet')
      + card('Waiting for a decision', sent.length, formatCurrency(sent.reduce(function (t, a) { return t + (Number(a.amount_requested) || 0); }, 0)) + ' requested')
      + card('Awarded', formatCurrency(won.reduce(function (t, a) { return t + (Number(a.data.tracking.decision.amount) || 0); }, 0)), won.length === 1 ? '1 application' : won.length + ' applications')
      + card('Dates in the next 30 days', due.length - late, late ? late + ' already past' : 'None past') + '</div>';
  }
  function field(label, html, wide) { return '<label class="tic-field"' + (wide ? ' style="grid-column:1/-1;"' : '') + '><span class="tic-field-lbl">' + esc(label) + '</span>' + html + '</label>'; }

  function detailsHtml(a, edit) {
    var d = a.data || {}, snap = d.program || {}, dis = edit ? '' : ' disabled', form = formFor(a.program_id);
    var need = (snap.need || []).map(function (n, i) {
      var hint = needHint(n);
      return '<label class="fund-need"><input type="checkbox" data-need="' + i + '"' + ((d.checklist || {})[n.item] ? ' checked' : '') + dis + '/><span>' + esc(n.item) + (hint ? '<small>' + esc(hint) + '</small>' : '') + '</span></label>';
    }).join('');
    return '<div class="fund-warn">' + (form ? form.intro
        : 'Use this card to track what you’ve gathered. It doesn’t fill in the funder’s form or send anything to them. Once you’ve sent it, record that on the Tracking tab.') + '</div>'
      + section('Application', '<div class="tic-grid-2">'
        + field('Title', '<input class="tic-input" id="fa_title" maxlength="200" value="' + esc(a.title) + '"' + dis + '/>', true)
        + field('Deadline', '<input class="tic-input" id="fa_deadline" type="date" value="' + esc(a.deadline || '') + '"' + dis + '/>')
        + field(form ? form.amountLabel : 'Amount requested', '<input class="tic-input" id="fa_amount" inputmode="decimal" placeholder="$0" data-fund-money value="' + esc(a.amount_requested == null ? '' : Number(a.amount_requested).toLocaleString('en-CA')) + '"' + (form ? ' disabled' : dis) + '/>')
        + field('Person responsible', '<input class="tic-input" id="fa_contact" maxlength="200" value="' + esc(d.contact || '') + '"' + dis + '/>')
        + field('Status', '<input class="tic-input" value="' + esc(STATUS[a.status] || a.status) + '" disabled/>')
        + field('Notes', '<textarea class="tic-textarea" id="fa_notes" maxlength="5000"' + dis + '>' + esc(d.notes || '') + '</textarea>', true)
        + '</div>')
      + section('What you’ll need', need)
      + section('About the program', facts([['Amount', snap.amount], ['When to apply', snap.when], ['Details from', fmtDate(snap.checked)]]) + sourceLinks({ url: snap.url, funder: a.funder }, null));
  }
  function openApplication(id, tab) {
    var a = S.apps.find(function (x) { return x.id === id; }); if (!a) return;
    var edit = canManage() && a.status === 'draft', form = formFor(a.program_id), panels = detailsHtml(a, edit);
    S.openApp = a; S.dirty = false; S.trackDirty = false; S.form = null;
    S.formTab = tab || (SENT.indexOf(a.status) !== -1 ? 'tracking' : 'details');
    if (form) S.form = form.open(a, formContext(a, edit));
    var tabs = [['details', 'Details']].concat(form ? form.tabs : [], [['tracking', 'Tracking']]);
    panels = tabs.map(function (x) { return '<div data-form-panel="' + x[0] + '">' + (x[0] === 'details' ? panels : x[0] === 'tracking' ? trackingHtml(a) : '') + '</div>'; }).join('');
    openShell(a.application_number, a.title, a.program_name, panels,
      (edit ? '<button type="button" class="btn btn-ghost" data-fund="archive">Archive</button>' : '')
      + '<span class="fund-saved" id="fa_saved" aria-live="polite"></span><span class="tic-footer-spacer"></span>'
      + '<button type="button" class="btn btn-ghost" data-fund="close">Close</button>'
      + (edit ? '<button type="button" class="btn btn-primary" data-fund="save">Save</button>' : ''));
    el('fundModal').querySelector('.tic-hero').insertAdjacentHTML('afterend', '<div class="tic-tabs" role="tablist">' + tabs.map(function (x) {
      return '<button type="button" class="tic-tab" role="tab" data-fund="form-tab" data-tab="' + x[0] + '">' + esc(x[1]) + '</button>';
    }).join('') + '</div>');
    showFormTab(S.formTab);
    if (!form) return;
    var F = S.form;
    form.load(F).then(function () { if (S.form === F) renderForm(); });
  }

  // ---- programs the app can fill in (window.FUNDING_FORMS) -------------------
  function formContext(a, edit) {
    return {
      app: a, edit: edit, canManage: canManage(), canApprove: canApprove(), rest: rest, headers: headers, me: me, today: today, toast: toast, profileValue: profileValue,
      region: REGIONS[regionCode(profileValue('province'))] || '',
      others: function () { return S.apps.filter(function (x) { return x.id !== a.id && ['declined', 'withdrawn'].indexOf(x.status) === -1; }); },
      rerender: renderForm,
      focus: function (sel) { var t = el('fundModal').querySelector(sel); if (t) t.focus(); },
      goTo: function (tab, sel) {
        showFormTab(tab);
        var t = el('fundModal').querySelector(sel); if (!t) return;
        t.focus({ preventScroll: true }); t.scrollIntoView({ block: 'center' });
      },
      // Open another page, keeping edits, so that Back returns to this tab.
      leave: async function (url) {
        if (S.dirty && !await saveApplication()) return;
        history.replaceState(null, '', location.pathname + '?application=' + encodeURIComponent(a.id) + '&tab=' + S.formTab);
        consumeNavReferrer();   // so the next page's Back button uses the browser's history
        S.left = true;
        location.href = url;
      },
      dirty: markDirty, status: changeStatus,
      audit: function (action, detail) { audit('FUND:' + a.application_number, action, a.application_number + ': ' + detail); }
    };
  }
  function markDirty() { S.dirty = true; var s = el('fa_saved'); if (s) s.textContent = 'Unsaved changes'; }
  function renderForm() {
    if (!S.form) return;
    if (S.openApp.status === 'draft') formFor(S.openApp.program_id).refresh(S.form);
    if (S.formTab === 'details' || S.formTab === 'tracking') return;
    var host = el('fundModal').querySelector('[data-form-panel="' + S.formTab + '"]');
    host.innerHTML = formFor(S.openApp.program_id).render(S.form, S.formTab);
  }
  function showFormTab(name) {
    S.formTab = name;
    el('fundModal').querySelectorAll('[data-form-panel]').forEach(function (p) { p.hidden = p.getAttribute('data-form-panel') !== name; });
    el('fundModal').querySelectorAll('[data-fund="form-tab"]').forEach(function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('tic-active', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    renderForm();
    el('fundModal').querySelector('.tic-body').scrollTop = 0;
  }
  // Send for approval / approve / return / reopen. Unsaved edits are saved first,
  // so what gets approved is exactly what was on screen.
  async function changeStatus(status, data, action, message) {
    if (S.dirty && !await saveApplication()) return;
    var a = S.openApp; if (!a || S.busy) return;
    if (status === 'approved' ? !canApprove() : !(canManage() || canApprove())) return;
    S.busy = true;
    try {
      var row = await patchApp(a, { status: status, data: Object.assign({}, a.data, data) });
      S.apps = S.apps.map(function (x) { return x.id === row.id ? row : x; });
      audit('FUND:' + row.application_number, action, row.application_number + ': ' + row.title);
      renderApps(); openApplication(row.id, status === 'draft' ? 'homes' : 'review');
      toast(message);
    } catch (e) { saveFailed('status', e); } finally { S.busy = false; }
  }

  // Only writes when the row is unchanged since it was opened, so two people
  // can't silently overwrite each other.
  async function patchApp(a, patch) {
    patch.updated_at = new Date().toISOString(); patch.updated_by = me();
    var rows = await rest('housing_funding_applications?id=eq.' + encodeURIComponent(a.id) + '&updated_at=eq.' + encodeURIComponent(a.updated_at),
      { method: 'PATCH', headers: headers({ Prefer: 'return=representation' }), body: JSON.stringify(patch) });
    if (!rows || !rows.length) { var e = /** @type {any} */ (new Error('changed')); e.conflict = true; throw e; }
    return rows[0];
  }
  function saveFailed(what, e) {
    console.error('[funding] ' + what + ':', e);
    toast(e && e.conflict ? 'Someone else changed this, or your access changed. Reload the page before saving again.'
      : 'Not saved. ' + explain(e), 'error');
  }
  async function saveApplication() {
    var a = S.openApp; if (!a || !canManage() || a.status !== 'draft' || S.busy) return false;
    var title = el('fa_title').value.trim();
    if (!title) { showFormTab('details'); toast('Enter a title.', 'error'); el('fa_title').focus(); return false; }
    var snap = (a.data && a.data.program) || {}, checklist = {};
    el('fundModal').querySelectorAll('[data-need]').forEach(function (cb) {
      if (cb.checked) checklist[snap.need[+cb.getAttribute('data-need')].item] = true;
    });
    var raw = el('fa_amount').value.trim(), form = S.form && formFor(a.program_id), extra = {}, sent = '';
    if (form) { extra[form.key] = S.form.data; sent = JSON.stringify(S.form.data); }
    S.busy = true;
    try {
      var row = await patchApp(a, {
        title: title, deadline: el('fa_deadline').value || null, amount_requested: form ? (form.amount(S.form) || null) : (raw ? parseCurrency(raw) : null),
        data: Object.assign({}, a.data, { checklist: checklist, contact: el('fa_contact').value.trim(), notes: el('fa_notes').value.trim() }, extra)
      });
      S.apps = S.apps.map(function (x) { return x.id === row.id ? row : x; });
      S.openApp = row; S.dirty = !!form && JSON.stringify(S.form.data) !== sent;   // edits made while saving stay unsaved
      if (form) S.form.ctx.app = row;
      el('fund_card_title').textContent = row.title;
      el('fa_saved').textContent = S.dirty ? 'Unsaved changes' : 'Saved ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      audit('FUND:' + row.application_number, 'funding_application_updated', row.application_number + ': ' + row.title);
      renderApps();
      return true;
    } catch (e) { saveFailed('save', e); return false; } finally { S.busy = false; }
  }
  async function archiveApplication() {
    var a = S.openApp; if (!a || !canManage() || S.busy) return;
    if (!await showConfirm({ title: 'Archive ' + esc(a.application_number) + '?', message: 'It will no longer appear in the list. Its record is kept.', confirmText: 'Archive' })) return;
    S.busy = true;
    try {
      await patchApp(a, { archived: true });
      S.apps = S.apps.filter(function (x) { return x.id !== a.id; });
      audit('FUND:' + a.application_number, 'funding_application_archived', a.application_number + ': ' + a.title);
      S.dirty = false; renderApps(); closeCard();
      toast(a.application_number + ' archived.');
    } catch (e) { saveFailed('archive', e); } finally { S.busy = false; }
  }

  // ---- Tracking tab ---------------------------------------------------------
  // Drawn once when the card opens, so switching tabs keeps what was typed.
  function tkInput(label, id, value, o) {
    o = o || {};
    return field(label, '<input class="tic-input" id="' + id + '" maxlength="200"' + (o.date ? ' type="date"' : '') + (o.money ? ' inputmode="decimal" placeholder="$0" data-fund-money' : '')
      + (o.max ? ' max="' + o.max + '"' : '') + ' value="' + esc(o.money ? (value ? Number(value).toLocaleString('en-CA') : '') : value || '') + '"/>');
  }
  function tkButton(action, text, cls) { return '<button type="button" class="btn ' + (cls || 'btn-ghost') + ' btn-sm" data-fund="' + action + '">' + text + '</button>'; }
  function trackingHtml(a) {
    var t = (a.data && a.data.tracking) || {}, sub = t.submitted || {}, dec = t.decision || {}, can = canManage(), form = formFor(a.program_id), html = '';
    if (SENT.indexOf(a.status) === -1) {
      if (a.status !== (form ? 'approved' : 'draft')) return '<p class="fund-note">Once this application is approved and you’ve sent it to the funder, record it here.</p>';
      if (!can) return '<p class="fund-note">Not submitted yet.</p>';
      return section('Submitted to the funder', '<p class="fund-note">The app doesn’t send anything. Submit the application yourself, then record it here. After that its answers can’t be changed.</p><div class="tic-grid-2">'
        + tkInput('Date submitted', 'tk_sent', sub.date || today(), { date: true, max: today() }) + tkInput('Confirmation number, if you have one', 'tk_ref', sub.ref)
        + tkInput('Decision expected by, if known', 'tk_expected', sub.expected, { date: true }) + '</div>' + '<div class="fund-actions">' + tkButton('tk-submit', 'Record as submitted', 'btn-primary') + '</div>');
    }
    if (a.status === 'submitted') {
      html += can ? section('Submitted', '<div class="tic-grid-2">' + tkInput('Date submitted', 'tk_sent', sub.date, { date: true, max: today() }) + tkInput('Confirmation number', 'tk_ref', sub.ref)
          + tkInput('Decision expected by', 'tk_expected', sub.expected, { date: true }) + '</div><div class="fund-actions">' + tkButton('tk-details', 'Save details') + tkButton('tk-unsubmit', 'Undo: not submitted') + '</div>')
          + section('The funder’s decision', '<div class="tic-grid-2">' + field('Decision', '<select class="tic-input" id="tk_result">' + options({ awarded: 'Awarded', declined: 'Declined', withdrawn: 'We withdrew it' }, '', 'Waiting for a decision') + '</select>') + '</div><div id="tk_fields"></div>')
        : section('Submitted', facts([['Date submitted', fmtDate(sub.date)], ['Confirmation number', sub.ref], ['Decision expected', fmtDate(sub.expected)]]));
      return html;
    }
    html += section(STATUS[a.status], facts([['Amount awarded', dec.amount ? formatCurrency(dec.amount) : ''], ['Amount requested', a.amount_requested != null ? formatCurrency(a.amount_requested) : ''], ['Decision date', fmtDate(dec.date)],
      ['Agreement number', dec.ref], ['Notes', dec.note], ['Submitted', fmtDate(sub.date)], ['Confirmation number', sub.ref], ['Recorded by', dec.by]])
      + (can ? '<div class="fund-actions">' + tkButton('tk-correct', 'Correct the decision') + '</div>' : ''));
    if (a.status === 'awarded') {
      S.dates = (t.dates || []).map(function (x) { return Object.assign({}, x); });
      html += section('Reports and deadlines', (can ? '<p class="fund-note">Add the dates in your funding agreement, such as progress reports and the last day to spend. The next one shows in the applications list.</p>' : '') + '<div id="tk_dates">' + datesHtml(can) + '</div>'
        + (can ? '<div class="fund-actions">' + tkButton('tk-date-add', 'Add a date') + tkButton('tk-dates-save', 'Save dates', 'btn-primary') + '</div>' : ''));
      html += section('Capital Project', '<div id="tk_project">' + projectHtml(a) + '</div>');
    }
    return html;
  }
  function decisionHtml(result, dec) {
    if (!result) return '';
    var note = { awarded: 'Conditions or notes', declined: 'Reason the funder gave', withdrawn: 'Why it was withdrawn' }[result];
    return '<div class="tic-grid-2" style="margin-top:14px;">' + (result === 'awarded' ? tkInput('Amount awarded', 'tk_amount', dec.amount, { money: true }) + tkInput('Agreement number', 'tk_agreement', dec.ref) : '')
      + tkInput(result === 'withdrawn' ? 'Date withdrawn' : 'Decision date', 'tk_date', dec.date || today(), { date: true, max: today() })
      + field(note, '<textarea class="tic-textarea" id="tk_note" maxlength="3000">' + esc(dec.note || '') + '</textarea>', true) + '</div><div class="fund-actions">' + tkButton('tk-decide', 'Save decision', 'btn-primary') + '</div>';
  }
  function datesHtml(can) {
    if (!S.dates.length) return '<p class="fund-note">No dates yet.</p>';
    var dis = can ? '' : ' disabled';
    return S.dates.map(function (d, i) {
      return '<div class="fund-date"><input type="checkbox" data-tk-date="done" aria-label="Done"' + (d.done ? ' checked' : '') + dis + '/><input class="tic-input" data-tk-date="what" maxlength="120" aria-label="What is due" placeholder="Such as progress report" value="' + esc(d.what || '') + '"' + dis + '/>'
        + '<input class="tic-input" data-tk-date="date" type="date" aria-label="Date" value="' + esc(d.date || '') + '"' + dis + '/>' + (can ? '<button type="button" class="btn btn-ghost btn-sm" data-fund="tk-date-del" data-i="' + i + '" aria-label="Remove this date">Remove</button>' : '') + '</div>';
    }).join('');
  }
  function readDates() {
    S.dates = [].slice.call(el('tk_dates').querySelectorAll('.fund-date')).map(function (row) {
      function v(k) { return row.querySelector('[data-tk-date="' + k + '"]'); }
      return { what: v('what').value.trim(), date: v('date').value, done: v('done').checked };
    });
  }
  function val(id) { var x = el(id); return x ? x.value.trim() : ''; }
  function problem(text, id) { toast(text, 'error'); if (el(id)) el(id).focus(); return true; }
  // Save a tracking change. Unsaved edits on other tabs are saved first.
  async function track(patch, action, message, status) {
    if (S.dirty && !await saveApplication()) return;
    var a = S.openApp; if (!a || !canManage() || S.busy) return;
    S.busy = true;
    try {
      var body = { data: Object.assign({}, a.data, { tracking: Object.assign({}, a.data.tracking, patch) }) };
      if (status) body.status = status;
      var row = await patchApp(a, body);
      S.apps = S.apps.map(function (x) { return x.id === row.id ? row : x; });
      audit('FUND:' + row.application_number, action, row.application_number + ': ' + row.title);
      renderApps(); openApplication(row.id, 'tracking');
      toast(message);
    } catch (e) { saveFailed('tracking', e); } finally { S.busy = false; }
  }
  function readSubmitted() {
    var d = { date: val('tk_sent'), ref: val('tk_ref'), expected: val('tk_expected') };
    if (!d.date) return problem('Enter the date it was submitted.', 'tk_sent') && null;
    if (d.date > today()) return problem('The date submitted can’t be in the future.', 'tk_sent') && null;
    if (d.expected && d.expected < d.date) return problem('The decision date can’t be before the date submitted.', 'tk_expected') && null;
    return Object.assign(d, { by: me(), at: new Date().toISOString() });
  }
  function trackSubmit() {
    var d = readSubmitted(), a = S.openApp;
    if (d && a.status === (formFor(a.program_id) ? 'approved' : 'draft')) return track({ submitted: d }, 'funding_application_submitted', 'Recorded as submitted.', 'submitted');
  }
  function trackDetails() { var d = readSubmitted(); if (d) return track({ submitted: d }, 'funding_tracking_updated', 'Saved.'); }
  function trackDecide() {
    var a = S.openApp, result = val('tk_result'), d = /** @type {any} */ ({ result: result, date: val('tk_date'), note: val('tk_note'), by: me(), at: new Date().toISOString() });
    if (['awarded', 'declined', 'withdrawn'].indexOf(result) === -1) return;
    if (result === 'awarded') {
      d.amount = parseCurrency(val('tk_amount')); d.ref = val('tk_agreement');
      if (!(d.amount > 0)) return problem('Enter the amount awarded.', 'tk_amount');
    }
    if (!d.date) return problem('Enter the date.', 'tk_date');
    if (d.date > today()) return problem('The date can’t be in the future.', 'tk_date');
    if (d.date < ((a.data.tracking.submitted || {}).date || '')) return problem('The date can’t be before the date submitted.', 'tk_date');
    return track({ decision: d }, 'funding_application_' + result, STATUS[result] + '. Decision saved.', result);
  }
  function trackDates() {
    readDates();
    if (S.dates.some(function (d) { return !d.what || !d.date; })) { toast('Give each item a name and a date, or remove it.', 'error'); return; }
    return track({ dates: S.dates }, 'funding_tracking_updated', 'Dates saved.');
  }
  async function trackUnsubmit() {
    var a = S.openApp, back = formFor(a.program_id) ? 'approved' : 'draft';
    if (await showConfirm({ title: 'Mark as not submitted?', message: 'It goes back to “' + STATUS[back] + '”. The details you entered are kept.', confirmText: 'Mark as not submitted' })) return track({}, 'funding_submission_undone', 'Marked as not submitted.', back);
  }
  async function trackCorrect() {
    var a = S.openApp, g = a.data.tracking.grant;
    if (g) {   // the project's budget counts this award, so it has to come out there first
      try {
        var p = (await rest('housing_projects?select=id,data&id=eq.' + encodeURIComponent(g.projectId)) || [])[0];
        if (p && ((p.data && p.data.grants) || []).some(function (x) { return x.id === g.grantId; })) { toast('This award is in the budget of ' + g.projectNumber + '. Remove that grant in the Capital Project first.', 'error'); return; }
      } catch (e) { saveFailed('project check', e); return; }
    }
    if (await showConfirm({ title: 'Correct the decision?', message: 'It goes back to “Submitted” so you can enter the decision again.', confirmText: 'Correct it' })) return track({ grant: null }, 'funding_decision_reopened', 'Enter the decision again.', 'submitted');
  }

  // ---- an award becomes a Capital Project grant (housing_projects.data.grants) --
  function canLink() { return canManage() && moduleOn('projects') && APPROVAL_AUTHORITY.can('manageProjects', window.currentRole || ''); }
  function projectHtml(a) {
    var g = a.data.tracking.grant;
    if (g) return '<p class="fund-note">Added to <a href="projects.html?project=' + encodeURIComponent(g.projectId) + '">' + esc(g.projectNumber) + ', ' + esc(g.projectName) + '</a> as a grant of ' + esc(formatCurrency(g.amount)) + '.</p>';
    if (!canLink()) return '<p class="fund-note">Not added to a Capital Project.</p>';
    return '<p class="fund-note">Add this award to a project’s grants, so its budget and payment requests count it.</p><div class="fund-actions">' + tkButton('tk-project', 'Add to a Capital Project') + '</div>';
  }
  function grantsOf(p) { return (p.data && p.data.grants) || []; }
  function projectName(p) { return [p.project_number, p.name].filter(Boolean).join(', '); }
  async function openProjectPicker() {
    var a = S.openApp, host = el('tk_project'), form = formFor(a.program_id), dec = a.data.tracking.decision;
    host.innerHTML = '<p class="fund-note" role="status">Loading projects…</p>';
    try {
      S.projects = (await rest('housing_projects?select=id,project_number,name,status,budget,funding_source,data,updated_at&archived=eq.false&order=created_at.desc&limit=500') || []).filter(function (p) { return p.status !== 'cancelled'; });
    } catch (e) { console.error('[funding] projects:', e); if (S.openApp === a) { host.innerHTML = projectHtml(a); toast('Projects couldn’t be loaded. ' + explain(e), 'error'); } return; }
    if (S.openApp !== a) return;
    // An earlier try may have reached the project but not this application.
    var had = S.projects.filter(function (p) { return grantsOf(p).some(function (g) { return g.fundingAppId === a.id; }); })[0];
    if (had) return saveLink(had, grantsOf(had).filter(function (g) { return g.fundingAppId === a.id; })[0]);
    if (!S.projects.length) { host.innerHTML = '<p class="fund-note">There are no Capital Projects yet. <a href="projects.html">Create one</a>, then come back here.</p>'; return; }
    var own = (form && a.data[form.key] && a.data[form.key].projectId) || '';
    host.innerHTML = (form && form.grantNote ? '<div class="fund-warn">' + form.grantNote + '</div>' : '') + '<div class="tic-grid-2">'
      + field('Project', '<select class="tic-input" id="tk_prj"><option value="">Select</option>' + S.projects.map(function (p) { return '<option value="' + esc(p.id) + '"' + (p.id === own ? ' selected' : '') + '>' + esc(projectName(p)) + '</option>'; }).join('') + '</select>')
      + field('Grant', '<select class="tic-input" id="tk_grant"></select>') + tkInput('Amount for the project', 'tk_prj_amount', form && form.grantNote ? '' : dec.amount, { money: true })
      + '</div><div class="fund-actions">' + tkButton('tk-link', 'Add to the project', 'btn-primary') + tkButton('tk-project-cancel', 'Cancel') + '</div>';
    grantChoices();
  }
  // Staff may already have typed this grant into the project, so offer to update it.
  function grantChoices() {
    var p = S.projects.find(function (x) { return x.id === val('tk_prj'); });
    el('tk_grant').innerHTML = '<option value="">Add as a new grant</option>' + (p ? grantsOf(p) : []).filter(function (g) { return g.id && !g.fundingAppId; }).map(function (g) {
      return '<option value="' + esc(g.id) + '">Already listed: ' + esc((g.source || 'Grant') + ', ' + formatCurrency(g.amount || 0)) + '</option>';
    }).join('');
  }
  async function linkAward() {
    var a = S.openApp, dec = a.data.tracking.decision, p = S.projects.find(function (x) { return x.id === val('tk_prj'); }), gid = val('tk_grant'), amount = parseCurrency(val('tk_prj_amount'));
    if (!canLink() || S.busy) return;
    if (!p) return problem('Choose a project.', 'tk_prj');
    if (!(amount > 0)) return problem('Enter the amount for the project.', 'tk_prj_amount');
    var mine = { amount: amount, reference: dec.ref || '', fundingAppId: a.id, fundingAppNumber: a.application_number }, grant = null;
    var grants = grantsOf(p).map(function (g) { return g.id === gid && gid ? (grant = Object.assign({}, g, mine, { reference: dec.ref || g.reference || '' })) : g; });
    if (!grant) grants.push(grant = Object.assign({ id: crypto.randomUUID(), source: a.funder || a.program_name }, mine));
    // Same rule as projects-init.js: with grants listed, the budget is their total.
    var budget = Math.round(grants.reduce(function (t, g) { return t + (Number(g.amount) || 0); }, 0) * 100) / 100, was = Number(p.budget) || 0;
    if (!await showConfirm({ title: 'Add to ' + esc(p.project_number || p.name) + '?', confirmText: 'Add to the project',
      message: 'The project’s budget ' + (was === budget ? 'stays at ' + esc(formatCurrency(budget)) : 'changes from ' + esc(formatCurrency(was)) + ' to ' + esc(formatCurrency(budget))) + ', the total of its grants.' + (was > 0 && grants.length === 1 && !gid ? ' It has no other grants listed. If other money pays for the rest, add that to the project’s grants too.' : '') })) return;
    S.busy = true;
    try {
      var rows = await rest('housing_projects?id=eq.' + encodeURIComponent(p.id) + '&updated_at=eq.' + encodeURIComponent(p.updated_at), { method: 'PATCH', headers: headers({ Prefer: 'return=representation' }),
        body: JSON.stringify({ data: Object.assign({}, p.data, { grants: grants }), budget: budget, funding_source: grants.map(function (g) { return g.source; }).filter(Boolean).join(', '), updated_at: new Date().toISOString() }) });
      if (!rows || !rows.length) { toast('That project was just changed by someone else. Choose it again.', 'error'); S.busy = false; return openProjectPicker(); }
      audit('PRJ:' + p.id, 'project_grant_from_funding', projectName(p) + ': ' + formatCurrency(amount) + ' from ' + a.application_number);
    } catch (e) { saveFailed('project grant', e); return; } finally { S.busy = false; }
    return saveLink(p, grant);
  }
  function saveLink(p, g) {
    readDates();   // keep dates typed but not saved yet
    return track({ dates: S.dates.filter(function (d) { return d.what && d.date; }), grant: { projectId: p.id, projectNumber: p.project_number || 'Project', projectName: p.name, grantId: g.id, amount: Number(g.amount) || 0, by: me(), at: new Date().toISOString() } }, 'funding_award_linked', 'Added to ' + projectName(p) + '.');
  }

  // ---- Nation profile tab ---------------------------------------------------
  function renderProfile() {
    var host = el('fund_profile');
    if (!S.profileLoaded) {
      host.innerHTML = '<div class="fund-warn">The nation profile couldn’t be loaded. ' + esc(S.profileError) + '</div><button type="button" class="btn btn-primary" data-fund="reload">Try again</button>';
      return;
    }
    var dis = canManage() ? '' : ' disabled', def = settingsValues(), m = S.profileMeta;
    host.innerHTML = '<p class="fund-note">Answers funders ask for again and again. Save them once here to have them ready for each application. Answers marked \u201cFrom Settings\u201d follow your Nation settings until you change them here. '
      + 'Don’t enter bank account details: those go straight into the funder’s own form.</p>'
      + PROFILE_SECTIONS.map(function (sec) {
        return '<div class="fund-sec"><div class="tic-section-h">' + esc(sec.title) + '</div><div class="tic-grid-2">' + sec.fields.map(function (f) {
          var v = profileValue(f.k), attr = ' data-profile="' + f.k + '"' + dis, h;
          if (f.type === 'region') h = '<select class="tic-input"' + attr + '>' + options(REGIONS, v, 'Select') + '</select>';
          else if (f.type === 'select') h = '<select class="tic-input"' + attr + '>' + options(f.opts.reduce(function (o, x) { o[x] = x; return o; }, {}), v, 'Select') + '</select>';
          else h = '<input class="tic-input" maxlength="300" type="' + (f.type || 'text') + '"' + (f.type === 'number' ? ' min="0" step="1"' : '')
            + (f.type === 'tel' ? ' oninput="fmtPhone(this)"' : '') + (f.hint ? ' placeholder="' + esc(f.hint) + '"' : '') + ' value="' + esc(v) + '"' + attr + '/>';
          if (def[f.k] && v === def[f.k]) h += '<span class="fund-saved">From Settings</span>';
          return field(f.label, h, f.wide);
        }).join('') + '</div></div>';
      }).join('')
      + '<div class="fund-actions">' + (canManage() ? '<button type="button" class="btn btn-primary" data-fund="save-profile">Save profile</button>' : '')
      + '<span class="fund-saved" id="fp_saved" aria-live="polite">' + (m ? 'Last saved ' + esc(fmtDate(m.updated_at)) + (m.updated_by ? ' by ' + esc(m.updated_by) : '') : 'Not saved yet') + '</span></div>';
  }
  async function saveProfile() {
    if (!canManage() || S.busy) return;
    var data = Object.assign({}, S.profile), def = settingsValues();
    el('fund_profile').querySelectorAll('[data-profile]').forEach(function (i) {
      var k = i.getAttribute('data-profile'), v = i.value.trim();
      if (v && v !== def[k]) data[k] = v; else delete data[k];   // matches Settings: keep following it
    });
    var bad = [].slice.call(el('fund_profile').querySelectorAll('[data-profile]')).filter(function (i) { return !i.checkValidity(); })[0];
    if (bad) { bad.reportValidity(); return; }
    S.busy = true;
    try {
      var row = { id: 1, data: data, updated_by: me(), updated_at: new Date().toISOString() };
      await rest('housing_funding_profile?on_conflict=id', { method: 'POST', headers: headers({ Prefer: 'resolution=merge-duplicates,return=minimal' }), body: JSON.stringify(row) });
      S.profile = data; S.profileMeta = row; S.profileDirty = false;
      audit('FUND:PROFILE', 'funding_profile_updated', 'Funding nation profile updated');
      renderProfile();
      toast('Nation profile saved.');
    } catch (e) { saveFailed('profile', e); } finally { S.busy = false; }
  }

  // ---- tabs + events --------------------------------------------------------
  function setTab(name) {
    S.tab = name;
    document.querySelectorAll('.fund-tab').forEach(function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('is-on', on); b.setAttribute('aria-selected', on ? 'true' : 'false');
    });
    ['programs', 'applications', 'profile'].forEach(function (t) { el('fund_' + t).classList.toggle('is-on', t === name); });
  }
  async function loadAll() {
    await Promise.all([loadCatalogue(), loadApps(), loadProfile()]);
    if (!S.filters.region) S.filters.region = profileValue('province');
    renderPrograms(); renderApps(); renderProfile();
  }
  var ACTIONS = {
    tab: function (b) { setTab(b.getAttribute('data-tab')); },
    program: function (b) { openProgram(b.getAttribute('data-id')); },
    start: function (b) { startApplication(b.getAttribute('data-id')); },
    application: function (b) { openApplication(b.getAttribute('data-id')); },
    'form-tab': function (b) { showFormTab(b.getAttribute('data-tab')); },
    rr: function (b) { if (S.form) formFor(S.openApp.program_id).act(S.form, b); },
    save: async function () { if (await saveApplication()) toast('Saved.'); },
    'msg-close': function () { el('fund_msg').remove(); },
    archive: archiveApplication, close: closeCard,
    'tk-submit': trackSubmit, 'tk-details': trackDetails, 'tk-unsubmit': trackUnsubmit, 'tk-decide': trackDecide, 'tk-correct': trackCorrect, 'tk-dates-save': trackDates,
    'tk-date-add': function () { readDates(); S.dates.push({ what: '', date: '', done: false }); S.trackDirty = true; el('tk_dates').innerHTML = datesHtml(true); el('tk_dates').querySelector('.fund-date:last-child [data-tk-date="what"]').focus(); },
    'tk-date-del': function (b) { readDates(); S.dates.splice(+b.getAttribute('data-i'), 1); S.trackDirty = true; el('tk_dates').innerHTML = datesHtml(true); },
    'tk-project': openProjectPicker, 'tk-link': linkAward, 'tk-project-cancel': function () { el('tk_project').innerHTML = projectHtml(S.openApp); },
    'save-profile': saveProfile, reload: loadAll
  };
  function bind() {
    document.addEventListener('click', function (e) {
      // One tool tip open at a time.
      var at = /** @type {HTMLElement} */ (e.target), tip = at.closest('.tip-btn');
      if (!at.closest('.tip-panel')) document.querySelectorAll('#fundModal .tip-panel.is-open').forEach(function (t) { if (!tip || tip.getAttribute('aria-controls') !== t.id) t.classList.remove('is-open'); });
      var b = /** @type {HTMLElement} */ (e.target).closest('[data-fund]');
      if (b && ACTIONS[b.getAttribute('data-fund')]) ACTIONS[b.getAttribute('data-fund')](b);
    });
    function onEdit(e) {
      var t = /** @type {HTMLInputElement} */ (e.target), key = t.getAttribute && t.getAttribute('data-fund-filter');
      if (key) { S.filters[key] = t.value; renderProgramGrid(); return; }
      if (t.hasAttribute && t.hasAttribute('data-fund-money')) fmtCurrency(t);
      if (t.closest && t.closest('[data-form-panel="tracking"]')) {
        S.trackDirty = true;
        if (t.id === 'tk_result' && e.type === 'change') el('tk_fields').innerHTML = decisionHtml(t.value, S.openApp.data.tracking.decision || {});
        if (t.id === 'tk_prj') grantChoices();
      } else if (t.closest && t.closest('#fundModal') && S.openApp) {
        if (S.form) formFor(S.openApp.program_id).edited(S.form, t);
        if (S.openApp.status === 'draft' && !t.hasAttribute('data-rr-pick')) markDirty();
      }
      if (t.hasAttribute && t.hasAttribute('data-profile')) { S.profileDirty = true; el('fp_saved').textContent = 'Unsaved changes'; }
    }
    document.addEventListener('input', onEdit);
    document.addEventListener('change', function (e) { if (/** @type {HTMLElement} */ (e.target).id === 'tk_result') onEdit(e); });
    // Remember which homes are open, because the list is rebuilt after changes.
    document.addEventListener('toggle', function (e) {
      var t = /** @type {HTMLDetailsElement} */ (e.target);
      if (S.form && t.hasAttribute && t.hasAttribute('data-home')) { var h = S.form.data.homes[+t.getAttribute('data-home')]; if (h) S.form.openHomes[h.unitId] = t.open; }
    }, true);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && el('fundModal').classList.contains('is-open') && !document.querySelector('.modal-z-1100.is-open')) closeCard();
    });
    // A page restored from the browser's memory still has the old records.
    window.addEventListener('pageshow', function (e) { if (e.persisted && S.left) location.reload(); });
    window.addEventListener('beforeunload', function (e) { if (S.dirty || S.trackDirty || S.profileDirty) { e.preventDefault(); e.returnValue = ''; } });
  }

  // ---- boot (mirrors projects-init.js) --------------------------------------
  function blocked() {
    if (window.CLFN_MODULES && !window.CLFN_MODULES.isEnabled(MODULE_KEY)) {
      if (typeof showModuleDisabledNotice === 'function') showModuleDisabledNotice('Funding');
      else window.location.href = 'housing.html';
      return true;
    }
    return false;
  }
  (async function init() {
    try {
      var token = sessionStorage.getItem('clfn_housing_token');
      if (!token) { window.location.href = 'index.html'; return; }
      var savedRole = sessionStorage.getItem('clfn_housing_role') || 'housing_employee_l1';
      HOUSING_HEADERS['Authorization'] = 'Bearer ' + token;
      HOUSING_SESSION.accessToken = token; HOUSING_SESSION.role = savedRole;
      HOUSING_SESSION.name  = sessionStorage.getItem('clfn_housing_name') || '';
      HOUSING_SESSION.email = sessionStorage.getItem('clfn_housing_email_session') || '';
      window.currentRole = savedRole; window._realRole = savedRole;
      try { await resolveHousingRole(); } catch (e) { console.warn('[funding] role resolve:', e); }
      var r = HOUSING_SESSION.role || savedRole;
      window.currentRole = r; window._realRole = r;

      updateHeaderUser(r); updateRoleSwitcherVisibility(); renderHeaderNav(); applyRoleVisibility(r); setHeaderNavActive('admin');
      document.body.style.opacity = '1';
      // Settings carry the module switch, approval authority and the nation theme.
      // This module is OFF by default, so it is checked only once they are loaded.
      try { await loadHousingData(); } catch (e) { console.warn('[funding] data load:', e); }
      initModuleEnablement();
      if (blocked()) return;
      initApprovalAuthority();
      if (!canRead()) {
        toast('Your account doesn’t have access to Funding.', 'error');
        window.location.href = 'housing.html';
        return;
      }
      bind();
      el('fundingView').style.display = 'flex';
      await loadAll();
      // Back from a page opened by leave(): reopen the application where it was.
      var from = new URLSearchParams(location.search), back = from.get('application');
      if (back) {
        history.replaceState(null, '', location.pathname);
        if (S.apps.some(function (a) { return a.id === back; })) { setTab('applications'); openApplication(back, from.get('tab')); }
      }
    } catch (e) {
      console.error('[funding] init error:', e);
    } finally { document.body.style.opacity = '1'; }
  }());
}());
