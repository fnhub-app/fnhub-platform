/* ============================================================
 * funding-rrap.js - CMHC On-Reserve RRAP application (Phase FN 2)
 * Builds the application from units, inspections and Maintenance Requests,
 * lets staff check every answer, and fills CMHC's own checklist workbook.
 *
 * Plugs into funding-init.js through window.FUNDING_FORMS['<program id>'].
 * Everything lives in housing_funding_applications.data.rrap.
 *
 * Rules: code fills the facts. AI only suggests which of CMHC's own choices a
 * repair matches, and is sent the repair category and wording, nothing about
 * the household. The app never answers the income question and never holds bank
 * details. See docs/funding/RRAP-ON-RESERVE-MATCH.md.
 *
 * The workbook is templates/rrap-checklist-2026.xlsx (CMHC, June 2026),
 * unmodified. WORK and the choice lists below must match its hidden
 * "New RRAP Items" sheet exactly, spelling and trailing spaces included. When
 * CMHC publishes a new one, replace the file AND recheck the lists and cells.
 * ============================================================ */

'use strict';

(function () {
  var TEMPLATE = 'templates/rrap-checklist-2026.xlsx';
  var HOMES_PER_FILE = 6, MAX_REPAIRS = 20;
  var UNIT_MAX = 60000, UNIT_MAX_HIGHER = 75000;   // Application Guide, September 2026

  var WORK = {
    'Accessibility/Adaptations': ['Install wheelchair ramp or lift system (exterior)', 'Install chair lift (interior)', 'Repair wheelchair ramp or lift system', 'Repair/replace/install handrail', 'Modify doorways', 'Modify kitchen', 'Modify bathroom', 'Moving laundry room to main floor', 'Other, please specify in "Additional Details"'],
    'Bathroom': ['Repair/replace toilet', 'Replace vanity', 'Repair/replace plumbing fixtures', 'Repair/replace bathroom fan', 'Subfloor soft, deteriorated and unsafe', 'Repair/replace floor finish (vinyl and/or carpeting)', 'Mould remediation', 'Drywall repairs and painting', 'Repair/replace windows', 'Replace doors', 'Adding GFI receptacles/electrical outlets', 'Replace electrical wiring ', 'Install insulation', 'Framing repairs', 'Repair/replace interior closet doors', 'Other, please specify in "Additional Details"'],
    'Bedroom': ['Repair/replace windows', 'Replace doors', 'Drywall repairs and painting', 'Adding GFI receptacles/electrical outlets', 'Replace electrical wiring ', 'Subfloor soft, deteriorated and unsafe', 'Repair/replace floor finish (vinyl and/or carpeting)', 'Mould remediation', 'Installing smoke alarms', 'Installing carbon monoxide detectors', 'Additional bedroom(s) to meet National Occupancy Standard', 'Install insulation', 'Framing repairs', 'Repair/replace interior closet doors', 'Means of egress (window or door)', 'Other, please specify in "Additional Details"'],
    'Common Areas': ['Repair/replace windows', 'Drywall repairs and painting', 'Replace stairs and/or landings', 'Adding GFI receptacles/electrical outlets', 'Replace electrical wiring ', 'Subfloor soft, deteriorated and unsafe', 'Repair/replace floor finish (vinyl and/or carpeting)', 'Mould remediation', 'Installing smoke alarms', 'Installing carbon monoxide detectors', 'Install insulation', 'Framing repairs', 'Repair/replace interior closet doors', 'Repair/replace/condemn chimney', 'Other, please specify in "Additional Details"'],
    'Exterior': ['Roof repairs/replacement', 'Repair/install eavestrough', 'Replace stairs and/or landings', 'Repair/replace/install handrail', 'Repair/replace windows', 'Replace doors', 'Repair/replace exterior finishes ', 'Cracked foundation', 'Repair/replace vapor barrier/insultation', 'Grade exterior for drainage', 'Adding GFI receptacles', 'Exterior lights not working', 'Means of egress (window or door)', 'Other, please specify in "Additional Details"'],
    'Interior/Throughout': ['Replace doors', 'Drywall repairs and painting', 'Replace stairs and/or landings', 'Repair/replace/install handrail', 'Adding GFI receptacles/electrical outlets', 'Replace electrical wiring ', 'Subfloor soft, deteriorated and unsafe', 'Repair/replace floor finish (vinyl and/or carpeting)', 'Mould remediation', 'Installing smoke alarms', 'Installing carbon monoxide detectors', 'Install insulation', 'Framing repairs', 'Repair/replace interior closet doors', 'Means of egress (window or door)', 'Other, please specify in "Additional Details"'],
    'Kitchen': ['Replace kitchen cabinets', 'Repair kitchen cabinets', 'Replace countertop', 'Repair/replace plumbing fixtures', 'Repair/replace range hood fan', 'Subfloor soft, deteriorated and unsafe', 'Repair/replace floor finish (vinyl and/or carpeting)', 'Mould remediation', 'Drywall repairs and painting', 'Repair/eplace windows', 'Replace doors', 'Adding GFI receptacles/electrical outlets', 'Replace electrical wiring ', 'Install insulation', 'Installing smoke alarms', 'Installing carbon monoxide detectors', 'Framing repairs', 'Other, please specify in "Additional Details"'],
    'Other': ['Fees, inspections and permits', 'Enter description in "Additional Details"'],
    'Utilities': ['Repair/replace furnace', 'Repair/replace electric baseboard heaters', 'Repair/replace/install HRV', 'Repair/replace hot water tank', 'Repair/replace plumbing fixtures', 'Repair/replace sump pump', 'Repair/replace septic tank', 'Repair/replace septic tank and septic field ', 'Repair/replace electrical panel', 'Adding GFI receptacles', 'Install insulation', 'Installing smoke alarms', 'Installing carbon monoxide detectors', 'Repair/replace/condemn chimney', 'Repair/replace flue pipes', 'Clearances to combustible materials (stoves and furnaces)', 'Other, please specify in "Additional Details"']
  };
  var OTHER_TEXT = /Additional Details/;
  var OWNERS = ['First Nation Owned', 'Occupant Owned'];
  var TYPES = ['Single Dwelling', 'Semi-Detached', 'Duplex', 'Row', 'Apartment'];
  var SENIOR = ['Senior (55+)', 'Person with disability', 'Senior (55+) and a person with disability', 'Neither'];
  var NOT_HOMES = ['admin_building', 'band_building', 'commercial_building'];

  var QUESTIONS = [
    { k: 'sections', q: 'Are any of the properties currently under Section 26, 27, 61 or 95?',
      tip: ['These are parts of the National Housing Act that CMHC has used to fund housing. Answer Yes if any home on this application is still under one of these agreements.',
        '<strong>Section 26:</strong> older low-rent housing loans (limited dividend)<br><strong>Section 27:</strong> older non-profit housing, before 1979<br><strong>Section 61:</strong> older co-operative housing, before 1979<br><strong>Section 95:</strong> non-profit housing, including CMHC’s current on-reserve program',
        '<strong>Why it matters:</strong> for these homes, RRAP only covers changes for seniors and people with disabilities.',
        '<strong>Not sure?</strong> Check the home’s CMHC agreement or ask your CMHC contact. The app can only spot homes whose funder is set to CMHC Section 95.'] },
    { k: 'timeline', q: 'Can the work start within 3 months of approval and finish within 12 months?', explain: true },
    { k: 'trades', q: 'Are trades or laborers available for the planned dates?', explain: true },
    { k: 'access', q: 'Do you have access to the homes for repairs, inspections and monitoring?', explain: true },
    { k: 'occupants', q: 'For occupant-owned homes, have you discussed the project with the occupants?', explain: true }
  ];

  // Plain-keyword matching: [words in the request, CMHC work item, usual location].
  // The first rule that matches wins, so specific rules come first.
  var RULES = [
    [/wheelchair|\bramp\b|lift system/, /^Install wheelchair ramp/, 'Accessibility/Adaptations'],
    [/grab bar|walk-?in (tub|shower)|roll-?in shower/, /^Modify bathroom/, 'Accessibility/Adaptations'],
    [/widen.*door|door.*widen/, /^Modify doorways/, 'Accessibility/Adaptations'],
    [/smoke (alarm|detector)/, /^Installing smoke/, 'Interior/Throughout'],
    [/carbon monoxide|\bco (alarm|detector)/, /^Installing carbon/, 'Interior/Throughout'],
    [/mou?ld|mildew/, /^Mould remediation/, 'Interior/Throughout'],
    [/eaves?trough|gutter/, /eavestrough/, 'Exterior'],
    [/range hood/, /range hood/, 'Kitchen'],
    [/chimney/, /chimney/, 'Utilities'],
    [/flue/, /flue/, 'Utilities'],
    [/\broof|shingle/, /^Roof/, 'Exterior'],
    [/furnace/, /^Repair\/replace furnace/, 'Utilities'],
    [/baseboard heat|electric baseboard/, /baseboard/, 'Utilities'],
    [/\bhrv\b|heat recovery/, /HRV/, 'Utilities'],
    [/hot water (tank|heater)|water heater/, /hot water tank/, 'Utilities'],
    [/sump/, /sump pump/, 'Utilities'],
    [/septic (field|bed)|weeping bed/, /septic field/, 'Utilities'],
    [/septic/, /septic tank$/, 'Utilities'],
    [/electrical panel|breaker|fuse box/, /electrical panel/, 'Utilities'],
    [/gfi|gfci|outlet|receptacle/, /^Adding GFI/, 'Interior/Throughout'],
    [/wiring|rewire/, /electrical wiring/, 'Interior/Throughout'],
    [/toilet/, /^Repair\/replace toilet/, 'Bathroom'],
    [/vanity/, /^Replace vanity/, 'Bathroom'],
    [/(bathroom|exhaust) fan/, /bathroom fan/, 'Bathroom'],
    [/countertop|counter top/, /countertop/, 'Kitchen'],
    [/cabinet|cupboard/, /^Replace kitchen cabinets/, 'Kitchen'],
    [/subfloor|soft floor|floor.*(rot|soft|unsafe)/, /^Subfloor/, 'Interior/Throughout'],
    [/closet/, /closet/, 'Interior/Throughout'],
    [/handrail|railing/, /handrail/, 'Exterior'],
    [/stairs|steps|landing|\bdeck\b|porch/, /^Replace stairs/, 'Exterior'],
    [/foundation/, /^Cracked foundation/, 'Exterior'],
    [/siding|exterior (finish|wall)/, /exterior finishes/, 'Exterior'],
    [/vapou?r barrier/, /vapor barrier/, 'Exterior'],
    [/grading|drainage/, /^Grade exterior/, 'Exterior'],
    [/window/, /windows$/, 'Exterior'],
    [/\bdoors?\b/, /^Replace doors/, 'Interior/Throughout'],
    [/insulat/, /^Install insulation/, 'Interior/Throughout'],
    [/framing|joist|\bstuds?\b/, /^Framing/, 'Interior/Throughout'],
    [/drywall|paint|ceiling|walls?\b/, /^Drywall/, 'Interior/Throughout'],
    [/floor|carpet|vinyl|laminate/, /floor finish/, 'Interior/Throughout'],
    [/plumb|pipe|faucet|\btap\b|sink|\btub\b|shower/, /plumbing fixtures/, 'Utilities']
  ];
  var ROOMS = [[/kitchen/, 'Kitchen'], [/bathroom|washroom|toilet|\btub\b|shower/, 'Bathroom'], [/bedroom/, 'Bedroom'], [/exterior|outside|front door|back door/, 'Exterior'], [/hallway|living room|common area/, 'Common Areas']];

  // ---- small helpers --------------------------------------------------------
  function esc(v) { return escapeHtml(v == null ? '' : String(v)); }
  function num(v) { var n = parseFloat(String(v == null ? '' : v).replace(/[^0-9.]/g, '')); return isFinite(n) ? n : 0; }
  function money(n) { return '$' + Number(n || 0).toLocaleString('en-CA', { maximumFractionDigits: 2 }); }
  function moneyInput(v) { return v ? Number(v).toLocaleString('en-CA', { maximumFractionDigits: 2 }) : ''; }
  function plural(n, one) { return n + ' ' + one + (n === 1 ? '' : 's'); }
  function pick(list, re) { return (list || []).find(function (x) { return re.test(x); }) || ''; }
  function units() { return (typeof housingUnits !== 'undefined' && housingUnits) || []; }
  function unitOf(h) { return units().find(function (u) { return u.id === h.unitId; }) || null; }
  function appFor(u) {
    var all = (typeof applications !== 'undefined' && applications) || [];
    return (u && u.assignedTo && all.find(function (a) { return a.id === u.assignedTo; })) || null;
  }
  function shortAddr(u) { return [u.num, u.street].filter(Boolean).join(' ') || u.id; }
  function hasAccess(h) { return h.repairs.some(function (r) { return r.loc === 'Accessibility/Adaptations'; }); }
  function homeTotal(h) { return h.repairs.reduce(function (t, r) { return t + num(r.cost); }, 0); }
  function age(dob) { return window.policyAgeYears(dob); }

  // ---- matching a repair to CMHC's list -------------------------------------
  function match(text, room) {
    var t = String(text || '').toLowerCase();
    var where = room || (ROOMS.find(function (r) { return r[0].test(t); }) || [])[1] || '';
    for (var i = 0; i < RULES.length; i++) {
      if (!RULES[i][0].test(t)) continue;
      var here = where && pick(WORK[where], RULES[i][1]);
      if (here && RULES[i][2] !== 'Accessibility/Adaptations') return { loc: where, work: here };
      return { loc: RULES[i][2], work: pick(WORK[RULES[i][2]], RULES[i][1]) };
    }
    return { loc: where, work: '' };
  }
  function repair(desc, category, from, room, cost, mould) {
    var m = match(desc, room);
    if (!m.work && category) { var c = match(category, room); if (c.work) m = c; }
    var r = { from: from, cat: category || '', desc: String(desc || '').trim(), loc: m.loc, work: m.work,
      details: String(desc || '').trim().slice(0, 250), mould: mould, qty: '', cost: cost || '', src: {} };
    if (r.loc) r.src.loc = 'check';
    if (r.work) r.src.work = 'check';
    if (r.details) r.src.details = 'app';
    if (r.mould) r.src.mould = 'check';
    if (r.cost) r.src.cost = 'app';
    return r;
  }
  function started(s) {
    return s.approval_status === 'completed' || !!s.cancelled || !!s.archived || num(s.progress && s.progress.percent) > 0;
  }
  function openRequests(unitId) {
    return getUnitSowList(unitId).filter(function (s) { return !started(s) && (s.items || []).some(function (i) { return i.description || i.category; }); });
  }
  function repairsFor(u, inspection) {
    var out = [];
    openRequests(u.id).forEach(function (s) {
      var items = s.items.filter(function (i) { return i.description || i.category; });
      items.forEach(function (i) {
        var text = i.description || i.category, mould = /mou?ld|mildew/i.test(text) ? 'Yes' : (s.mold ? '' : 'No');
        var cost = num(i.quote) || num(i.cost) || (items.length === 1 ? num(s.totalCost) : 0);
        out.push(repair(text, i.category, s.project_number || 'Maintenance Request', '', cost, mould));
      });
    });
    if (out.length || !inspection) return out;
    // No open request: use what the last inspection marked as failed or needing repair.
    var rooms = { 'Exterior': 'Exterior', 'Kitchen': 'Kitchen', 'Bathroom(s)': 'Bathroom', 'Bedrooms': 'Bedroom', 'Mechanical': 'Utilities', 'Utility Connections': 'Utilities' };
    failedItems(inspection).forEach(function (i) {
      var text = i.item + (i.notes ? ': ' + i.notes : '');
      out.push(repair(text, i.section, 'Inspection ' + inspection.inspection_date, rooms[i.section] || 'Interior/Throughout', 0, /mou?ld|mildew/i.test(text) ? 'Yes' : 'No'));
    });
    return out;
  }
  function failedItems(ins) {
    var list = (ins && ins.checklist) || [];
    return (Array.isArray(list) ? list : []).filter(function (i) { return i && (i.rating === 'fail' || i.rating === 'needs_repair' || i.rating === 'repair'); });
  }

  // ---- one home, filled from the records -------------------------------------
  function buildHome(F, u) {
    var ins = F.inspections[u.id], a = appFor(u), h = { unitId: u.id, src: {}, checked: false };
    function set(k, v, how) { h[k] = v || ''; if (h[k]) h.src[k] = how; }
    set('address', [shortAddr(u), [u.city, u.province].filter(Boolean).join(' ')].filter(Boolean).join(', '), 'app');
    // Edit Unit falls back to the Nation's own postal code too, so suggest it.
    set('postal', u.postal || (window.NATION_CONFIG || {}).mailing_postal, u.postal ? 'app' : 'check');
    set('lot', u.lotNumber, 'app');
    set('gps', (u.latitude != null && u.longitude != null) ? Number(u.latitude).toFixed(5) + ', ' + Number(u.longitude).toFixed(5) : '', 'app');
    set('owner', (u.funder === 'privately_owned' || u.classification === 'Owned') ? OWNERS[1] : OWNERS[0], 'check');
    set('type', { 'detached unit': TYPES[0], 'duplex unit': TYPES[2] }[u.type], 'check');
    var co = a && a.coApp && [a.coApp.fn, a.coApp.ln].filter(Boolean).join(' ');
    set('occupant', [u.assignedName, co].filter(Boolean).join(' and '), 'app');
    if (a) {
      var people = [a.dob, a.coApp && a.coApp.dob].concat((a.habitants || []).map(function (p) { return p.dob; }));
      var senior = people.some(function (d) { var n = age(d); return n !== null && n >= 55; }), dis = !!(a.householdDisability || a.accessibility);
      set('senior', senior && dis ? SENIOR[2] : senior ? SENIOR[0] : dis ? SENIOR[1] : SENIOR[3], 'check');
    } else h.senior = '';
    h.income = '';
    h.repairs = repairsFor(u, ins);
    return h;
  }
  // Worst first: overall condition, then safety flags, then a failed inspection.
  function urgency(u, ins) {
    var best = 0;
    openRequests(u.id).forEach(function (s) {
      var n = ({ Critical: 40, Poor: 30, Fair: 20, Good: 10 }[s.condition] || 0)
        + ['mold', 'asbestos', 'electrical', 'structural', 'plumbing', 'fire'].filter(function (k) { return s[k]; }).length * 3;
      best = Math.max(best, n);
    });
    return best + (ins && ins.overall_status === 'fail' ? 5 : 0);
  }
  function candidates(F) {
    var out = { list: [], started: 0 }, used = {};
    F.data.homes.forEach(function (h) { used[h.unitId] = 1; });
    units().forEach(function (u) {
      if (u.archived || used[u.id] || NOT_HOMES.indexOf(u.type) !== -1) return;
      var ins = F.inspections[u.id], reqs = openRequests(u.id), n = reqs.length ? 0 : failedItems(ins).length;
      if (!reqs.length && !n) {
        if (getUnitSowList(u.id).some(function (s) { return !s.archived && !s.cancelled && s.approval_status !== 'completed' && started(s); })) out.started++;
        return;
      }
      var cost = 0, items = n;
      reqs.forEach(function (s) { (s.items || []).forEach(function (i) { if (i.description || i.category) { items++; cost += num(i.quote) || num(i.cost); } }); });
      out.list.push({ u: u, items: items, cost: cost, rank: urgency(u, ins), from: reqs.length ? 'Maintenance Request' : 'inspection',
        condition: (reqs.map(function (s) { return s.condition; }).filter(Boolean)[0]) || '', s95: u.funder === 'CMHC_95' });
    });
    out.list.sort(function (a, b) { return b.rank - a.rank || b.cost - a.cost; });
    return out;
  }

  // ---- opening + saving ------------------------------------------------------
  function blank() { return { v: 1, allocation: '', overAllocation: '', overMax: '', visit: { by: '', role: '', date: '', src: {} }, q: {}, homes: [] }; }
  function open(app, ctx) {
    var saved = app.data && app.data.rrap;
    var F = { data: Object.assign(blank(), saved ? JSON.parse(JSON.stringify(saved)) : {}), ctx: ctx, inspections: {}, inspectionsNote: '', picking: false, busy: false, openHomes: {} };
    F.picking = !F.data.homes.length;
    return F;
  }
  async function load(F) {
    try {
      var rows = await F.ctx.rest('inspections?select=unit_id,inspection_date,inspector_name,inspector_role,overall_status,checklist&order=inspection_date.desc&limit=2000') || [];
      rows.forEach(function (r) { if (!F.inspections[r.unit_id]) F.inspections[r.unit_id] = r; });
    } catch (e) { console.warn('[funding] inspections:', e); F.inspectionsNote = 'Inspections couldn’t be loaded, so homes and site visit details that come from them may be missing.'; }
  }
  function homeMax(F, h) { return (F.ctx.profileValue('remote') === 'Yes' || hasAccess(h)) ? UNIT_MAX_HIGHER : UNIT_MAX; }
  // The most CMHC could contribute: each home up to its maximum, all homes up to the allocation.
  function amount(F) {
    var t = F.data.homes.reduce(function (s, h) { return s + Math.min(homeTotal(h), homeMax(F, h)); }, 0);
    var cap = num(F.data.allocation);
    return cap ? Math.min(t, cap) : t;
  }

  // ---- checks ---------------------------------------------------------------
  // { stop: must be fixed before approval, warn: worth a look }. Each entry is
  // [group, parts]; a part is plain text or [text, target], which Review shows as
  // a link. A target is { tab, sel } in this card, or { pn, unit } for a request.
  function review(F) {
    var d = F.data, out = { stop: [], warn: [] };
    function stop(where, parts) { out.stop.push([where, parts]); }
    function warn(where, parts) { out.warn.push([where, parts]); }
    function needs(lead, links) {
      var parts = [lead];
      links.forEach(function (l, i) { if (i) parts.push(', '); parts.push(l); });
      return parts.concat('.');
    }
    function to(tab, sel) { return { tab: tab, sel: sel }; }
    function field(tab, path) { return to(tab, '[data-rr="' + path + '"]'); }
    if (!d.homes.length) stop('Homes', [['Add at least one home.', to('homes', '[data-rr-pick], [data-do="pick-open"]')]]);
    var general = 'Application', missing = [
      [num(d.allocation), 'allocation amount', 'allocation'], [d.visit.by, 'who did the site visit', 'visit.by'], [d.visit.role, 'their position', 'visit.role'],
      [d.visit.date, 'site visit date', 'visit.date'], [d.overAllocation, 'whether the Nation pays costs above the allocation', 'overAllocation'], [d.overMax, 'whether the Nation pays costs above the home maximum', 'overMax']
    ].filter(function (m) { return !m[0]; }).map(function (m) { return [m[1], field('answers', m[2])]; });
    if (missing.length) stop(general, needs('Still needed: ', missing));
    QUESTIONS.forEach(function (q) {
      var a = answer(F, q.k);
      if (!a.a) stop('Portal questions', [['Answer: ' + q.q, to('answers', '[data-rr-q="' + q.k + '"]')]]);
      else if (q.explain && a.a === 'No' && !a.n) stop('Portal questions', [['Explain the “No” answer: ' + q.q, to('answers', '[data-rr-qn="' + q.k + '"]')]]);
    });
    var seen = {}, total = 0;
    d.homes.forEach(function (h, i) {
      var name = 'Home ' + (i + 1) + ': ' + (h.address || h.unitId).split(',')[0], t = homeTotal(h), max = homeMax(F, h), u = unitOf(h), p = 'homes.' + i + '.';
      function button(what) { return to('homes', '[data-do="' + what + '"][data-h="' + i + '"]'); }
      var top = to('homes', '[data-home="' + i + '"] summary');
      total += t;
      var need = [['address', 'address'], ['postal', 'postal code'], ['owner', 'owner'], ['type', 'building type'], ['occupant', 'occupant'], ['senior', 'senior or disability'], ['income', 'income answer']]
        .filter(function (f) { return !h[f[0]]; }).map(function (f) { return [f[1], field('homes', p + f[0])]; });
      if (need.length) stop(name, needs('Still needed: ', need));
      if (h.income === 'No') stop(name, ['Income is above the limit, so this home doesn’t qualify. ', ['Remove it.', button('home-del')]]);
      if (!h.repairs.length) stop(name, [['Add at least one repair.', button('repair-add')]]);
      if (h.repairs.length > MAX_REPAIRS) stop(name, ['CMHC’s form holds ' + MAX_REPAIRS + ' repairs for each home. ', ['Combine or remove ' + (h.repairs.length - MAX_REPAIRS) + '.', top]]);
      h.repairs.forEach(function (r, n) {
        var rp = p + 'repairs.' + n + '.', miss = [];
        if (!r.loc) miss.push(['location', field('homes', rp + 'loc')]);
        if (!r.work) miss.push(['work', field('homes', rp + 'work')]);
        if (!num(r.cost)) miss.push(['cost', field('homes', rp + 'cost')]);
        if (OTHER_TEXT.test(r.work || '') && !r.details) miss.push(['details', field('homes', rp + 'details')]);
        if (miss.length) stop(name, needs('Repair ' + (n + 1) + ' needs: ', miss));
        if (r.flag) warn(name, [['Repair ' + (n + 1), field('homes', rp + 'work')], ' may not be covered: ' + r.flag]);
      });
      var other = h.repairs.findIndex(function (r) { return r.loc && r.loc !== 'Accessibility/Adaptations'; });
      if (u && u.funder === 'CMHC_95' && other !== -1) stop(name, ['This is a Section 95 home. Only accessibility and senior work qualifies. ', ['Check repair ' + (other + 1) + '.', field('homes', p + 'repairs.' + other + '.loc')]]);
      var reqs = {}; h.repairs.forEach(function (r) { if (/^SOW-/.test(r.from || '')) reqs[r.from] = 1; });
      getUnitSowList(h.unitId).forEach(function (s) {
        if (!reqs[s.project_number]) return;
        var req = [s.project_number, { pn: s.project_number, unit: h.unitId }];
        if (started(s)) stop(name, [req, ' is closed or has work recorded. Work done before CMHC receives the application isn’t covered. ', ['Remove its repairs.', top]]);
        else if (s.startDate && s.startDate < F.ctx.today()) warn(name, [req, ' has a start date that has passed. Confirm that no work has begun.']);
        if (s.fundSource && s.fundSource !== 'rrap') warn(name, [req, ' is set to a different fund source.']);
      });
      if (t > max) warn(name, [[money(t), top], ' is above the ' + money(max) + ' maximum for this home. The Nation would pay the rest.']);
      else if (t > UNIT_MAX) warn(name, [[money(t), top], ' is above the usual ' + money(UNIT_MAX) + ' maximum. Confirm with CMHC that the higher limit applies.']);
      if (seen[h.unitId]) stop(name, ['This home is listed twice. ', ['Remove one.', button('home-del')]]); seen[h.unitId] = 1;
      F.ctx.others().forEach(function (o) {
        if (o.data && o.data.rrap && (o.data.rrap.homes || []).some(function (x) { return x.unitId === h.unitId; })) warn(name, ['Also on ' + o.application_number + '. ', ['Check this home.', top]]);
      });
      if (!h.checked) stop(name, [['Tick “I’ve checked this home”.', field('homes', p + 'checked')]]);
    });
    if (num(d.allocation) && total > num(d.allocation)) warn(general, ['The homes total ' + money(total) + ', which is above the ', ['allocation', field('answers', 'allocation')], '. Homes at the top of the list come first.']);
    return out;
  }

  // A saved answer wins; otherwise what the records can tell us.
  function answer(F, k) {
    var s = F.data.q[k]; if (s && s.a) return s;
    if (k === 'sections' && F.data.homes.some(function (h) { var u = unitOf(h); return u && u.funder === 'CMHC_95'; })) return { a: 'Yes', n: (s && s.n) || '', src: 'app' };
    if (k === 'occupants' && F.data.homes.length && F.data.homes.every(function (h) { return h.owner === OWNERS[0]; })) return { a: 'N/A', n: (s && s.n) || '', src: 'app' };
    return { a: '', n: (s && s.n) || '' };
  }

  // ---- rendering ------------------------------------------------------------
  function at(F, path) {
    var p = path.split('.'), key = p.pop(), o = p.reduce(function (x, k) { return x && x[k]; }, F.data);
    return { o: o, k: key };
  }
  function badge(F, path, optional) {
    var t = at(F, path), v = t.o && t.o[t.k], src = t.o && t.o.src && t.o.src[t.k];
    if (!v) return optional ? ['', ''] : ['Needs you', 'need'];
    return { app: ['From your records', 'app'], check: ['Suggested: check', 'check'], ai: ['AI suggestion: check', 'check'] }[src] || ['', ''];
  }
  function badgeHtml(F, path, optional) {
    var b = badge(F, path, optional);
    return '<span class="fund-badge' + (b[1] ? ' is-' + b[1] : '') + '" data-rr-badge="' + path + '"' + (optional ? ' data-opt="1"' : '') + '>' + b[0] + '</span>';
  }
  function wrap(F, label, path, html, o) {
    o = o || {};
    if (o.tip) {   // the ? button can't sit inside the label, so the label points at the field
      var id = fieldId(path);
      return '<div class="tic-field"' + (o.wide ? ' style="grid-column:1/-1;"' : '') + '><div class="tic-field-lbl fund-t"><label for="' + id + '">' + esc(label) + '</label>' + tipHtml({ k: id, about: label, tip: o.tip }) + badgeHtml(F, path, o.optional) + '</div>'
        + html + (o.hint ? '<span class="fund-saved">' + esc(o.hint) + '</span>' : '') + '</div>';
    }
    return '<label class="tic-field"' + (o.wide ? ' style="grid-column:1/-1;"' : '') + '><span class="tic-field-lbl">' + esc(label) + badgeHtml(F, path, o.optional) + '</span>' + html + (o.hint ? '<span class="fund-saved">' + esc(o.hint) + '</span>' : '') + '</label>';
  }
  function fieldId(path) { return 'ff_' + path.replace(/[^A-Za-z0-9]+/g, '_'); }
  function dis(F) { return F.ctx.edit ? '' : ' disabled'; }
  function input(F, label, path, o) {
    o = o || {}; var t = at(F, path), v = t.o[t.k] || '';
    return wrap(F, label, path, '<input class="tic-input" id="' + fieldId(path) + '" data-rr="' + path + '" maxlength="' + (o.max || 250) + '"' + (o.type ? ' type="' + o.type + '"' : '')
      + (o.money ? ' inputmode="decimal" placeholder="$0" data-fund-money' : '') + (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + ' value="' + esc(o.money ? moneyInput(v) : v) + '"' + dis(F) + '/>', o);
  }
  function select(F, label, path, opts, o) {
    var t = at(F, path), v = t.o[t.k] || '';
    return wrap(F, label, path, '<select class="tic-input" id="' + fieldId(path) + '" data-rr="' + path + '"' + dis(F) + '><option value="">Select</option>' + opts.map(function (x) {
      return '<option value="' + esc(x) + '"' + (x === v ? ' selected' : '') + '>' + esc(x.trim()) + '</option>';
    }).join('') + '</select>', o);
  }
  function btn(action, text, extra, cls) { return '<button type="button" class="btn ' + (cls || 'btn-ghost') + ' btn-sm" data-fund="rr" data-do="' + action + '"' + (extra || '') + '>' + text + '</button>'; }
  function aiOn() { return typeof moduleOn === 'function' && moduleOn('ai_assistant') && typeof _aiCall === 'function'; }

  function homeStatus(F, i, rv) {
    var name = 'Home ' + (i + 1) + ':', n = (rv || review(F)).stop.filter(function (s) { return s[0].indexOf(name) === 0; }).length, h = F.data.homes[i];
    return money(homeTotal(h)) + ' · ' + plural(h.repairs.length, 'repair') + ' · ' + (n ? plural(n, 'item') + ' to fix' : 'Ready');
  }
  function repairHtml(F, i, n) {
    var r = F.data.homes[i].repairs[n], p = 'homes.' + i + '.repairs.' + n + '.', idx = ' data-h="' + i + '" data-r="' + n + '"';
    return '<div class="fund-repair"><div class="fund-repair-h"><strong>Repair ' + (n + 1) + '</strong>'
      + (r.from ? '<span class="fund-saved">' + esc(r.from) + (r.desc ? ': ' + esc(r.desc) : '') + '</span>' : '')
      + (F.ctx.edit ? btn('repair-del', 'Remove', idx + ' aria-label="Remove repair ' + (n + 1) + '"') : '') + '</div>'
      + (r.flag ? '<div class="fund-warn">AI thinks this may not be covered: ' + esc(r.flag) + '</div>' : '')
      + '<div class="tic-grid-2">' + select(F, 'Location', p + 'loc', Object.keys(WORK)) + select(F, 'Work', p + 'work', WORK[r.loc] || [])
      + input(F, 'Details', p + 'details', { wide: true, optional: !OTHER_TEXT.test(r.work || '') })
      + input(F, 'Cost', p + 'cost', { money: true, max: 14 }) + input(F, 'Quantity', p + 'qty', { optional: true, ph: 'Number or size, if known', max: 60 })
      + select(F, 'Mould related', p + 'mould', ['Yes', 'No'], { optional: true }) + '</div></div>';
  }
  function homeHtml(F, i, rv) {
    var h = F.data.homes[i], p = 'homes.' + i + '.', last = F.data.homes.length - 1, idx = ' data-h="' + i + '"';
    return '<details class="fund-home" data-home="' + i + '"' + (F.openHomes[h.unitId] ? ' open' : '') + '><summary><span class="fund-home-n">' + (i + 1) + '</span><span class="fund-home-t">' + esc(h.address || h.unitId)
      + '<small data-rr-status="' + i + '">' + esc(homeStatus(F, i, rv)) + '</small></span></summary><div class="fund-home-b">'
      + (F.ctx.edit ? '<div class="fund-actions">' + (i ? btn('home-up', 'Move up', idx) : '') + (i < last ? btn('home-down', 'Move down', idx) : '')
        + btn('home-refill', 'Fill again from records', idx) + btn('home-del', 'Remove home', idx) + '</div>' : '')
      + '<div class="tic-grid-2">' + input(F, 'Address', p + 'address', { wide: true }) + input(F, 'Postal code', p + 'postal', { max: 10 }) + input(F, 'Lot number', p + 'lot', { optional: true })
      + input(F, 'GPS location', p + 'gps', { optional: true }) + select(F, 'Who owns the home', p + 'owner', OWNERS) + select(F, 'Building type', p + 'type', TYPES)
      + input(F, 'Occupant names', p + 'occupant') + select(F, 'Senior or person with a disability', p + 'senior', SENIOR)
      + select(F, 'Is household income at or below CMHC’s limit?', p + 'income', ['Yes', 'No'], { hint: h.incomeBy ? 'Answered by ' + h.incomeBy + ' on ' + h.incomeAt : 'The limit is in your allocation letter. Check proof of income first.' })
      + '</div>' + (F.ctx.edit ? '<div class="fund-inv" data-rr-inv="' + i + '"' + (inventoryNote(h) ? '' : ' hidden') + '><span>' + esc(inventoryNote(h)) + '</span>' + btn('to-inventory', 'Save to Inventory', idx) + '</div>' : '')
      + h.repairs.map(function (r, n) { return repairHtml(F, i, n); }).join('')
      + (F.ctx.edit ? '<div class="fund-actions">' + btn('repair-add', 'Add repair', idx) + '</div>' : '')
      + '<label class="fund-need"><input type="checkbox" data-rr="' + p + 'checked"' + (h.checked ? ' checked' : '') + dis(F) + '/><span>I’ve checked this home’s details and repairs'
      + (h.checkedBy ? '<small>' + esc(h.checkedBy) + '</small>' : '') + '</span></label></div></details>';
  }
  function pickerHtml(F) {
    var c = candidates(F);
    if (!c.list.length) return '<p class="fund-note">No ' + (F.data.homes.length ? 'other ' : '') + 'homes have an open Maintenance Request or a failed inspection item. Add one to a home, then come back.</p>'
      + (F.data.homes.length ? btn('pick-close', 'Close list') : '');
    return '<p class="fund-note">Homes with open repairs, worst first. The app fills in each home you add.'
      + (c.started ? ' ' + plural(c.started, 'home') + ' left out because work has already started, which RRAP doesn’t cover.' : '') + '</p>'
      + '<div class="fund-pick">' + c.list.map(function (x) {
        return '<label class="fund-need"><input type="checkbox" data-rr-pick="' + esc(x.u.id) + '"/><span>' + esc(shortAddr(x.u)) + (x.u.assignedName ? ' · ' + esc(x.u.assignedName) : ' · No occupant on file')
          + '<small>' + esc([x.condition, plural(x.items, 'repair') + ' from ' + (x.from === 'inspection' ? 'the last inspection' : 'Maintenance Requests'), x.cost ? money(x.cost) : 'no costs yet'].filter(Boolean).join(' · '))
          + (x.s95 ? ' · Section 95: accessibility and senior work only' : '') + '</small></span></label>';
      }).join('') + '</div><div class="fund-actions">' + btn('pick-add', 'Add selected homes', '', 'btn-primary') + (F.data.homes.length ? btn('pick-close', 'Cancel') : '') + '</div>';
  }
  function homesHtml(F) {
    var rv = review(F);
    return (F.inspectionsNote ? '<div class="fund-warn">' + esc(F.inspectionsNote) + '</div>' : '')
      + (F.data.homes.length ? '<p class="fund-note">CMHC funds homes in this order, so put the greatest need first.</p>' : '')
      + F.data.homes.map(function (h, i) { return homeHtml(F, i, rv); }).join('')
      + (F.ctx.edit ? (F.picking ? '<div class="fund-sec">' + pickerHtml(F) + '</div>'
        : '<div class="fund-actions">' + btn('pick-open', 'Add homes', '', 'btn-primary') + (aiOn() ? btn('ai', F.busy ? 'Matching…' : 'Match repairs with AI', F.busy ? ' disabled' : '') : '') + '</div>'
          + (aiOn() ? '<p class="fund-note">AI reads only the repair category and wording, with known names and addresses taken out.</p>' : '')) : '');
  }
  function tipHtml(q) {
    var id = 'rr_tip_' + q.k;
    return '<span class="tip-host"><button type="button" class="tip-btn" aria-label="' + esc(q.about ? 'What does “' + q.about + '” mean?' : 'What does this mean?') + '" aria-controls="' + id + '" onclick="toggleTip(\'' + id + '\')">?</button></span>'
      + '<div class="tip-panel" id="' + id + '">' + q.tip.map(function (p) { return '<p class="tip-panel-body">' + p + '</p>'; }).join('')
      + '<button type="button" class="btn btn-ghost btn-sm" onclick="closeTip(\'' + id + '\')">Close</button></div>';
  }
  function answersHtml(F) {
    var yn = ['Yes', 'No'];
    return '<div class="tic-section"><div class="tic-section-h">Allocation and site visit</div><div class="tic-grid-2">'
      + input(F, 'RRAP allocation', 'allocation', { money: true, max: 16, hint: 'From your CMHC allocation letter' })
      + input(F, 'Site visit by', 'visit.by') + input(F, 'Their position', 'visit.role') + input(F, 'Site visit date', 'visit.date', { type: 'date' })
      + select(F, 'Will the Nation pay costs above the allocation?', 'overAllocation', yn) + select(F, 'Will the Nation pay costs above a home’s maximum?', 'overMax', yn) + '</div></div>'
      + '<div class="tic-section"><div class="tic-section-h">CMHC’s portal questions</div>' + QUESTIONS.map(function (q) {
        var a = answer(F, q.k), opts = q.k === 'occupants' ? ['Yes', 'No', 'N/A'] : yn;
        return '<div class="fund-q"><div class="tic-field"><div class="tic-field-lbl fund-q-t"><label for="rr_q_' + q.k + '">' + esc(q.q) + '</label>' + (q.tip ? tipHtml(q) : '') + '<span class="fund-badge' + (!a.a ? ' is-need">Needs you' : a.src ? ' is-app">From your records' : '">') + '</span></div>'
          + '<select class="tic-input" id="rr_q_' + q.k + '" data-rr-q="' + q.k + '"' + dis(F) + '><option value="">Select</option>' + opts.map(function (x) { return '<option' + (x === a.a ? ' selected' : '') + '>' + x + '</option>'; }).join('') + '</select></div>'
          + (q.explain && a.a === 'No' ? '<textarea class="tic-textarea" data-rr-qn="' + q.k + '" maxlength="2000" aria-label="Explain why" placeholder="Explain why"' + dis(F) + '>' + esc(a.n) + '</textarea>' : '') + '</div>';
      }).join('') + '<p class="fund-note">The portal also asks for the last 4 digits of the bank account. Type those straight into CMHC’s portal, never here.</p></div>';
  }
  function homeRange(f, n) {
    var from = f * HOMES_PER_FILE + 1, to = Math.min((f + 1) * HOMES_PER_FILE, n);
    return from === to ? 'home ' + from : 'homes ' + from + '–' + to;
  }
  function partHtml(p) {
    if (typeof p === 'string') return esc(p);
    var g = p[1], at = g.pn ? 'data-do="request" data-unit="' + esc(g.unit) + '" data-pn="' + esc(g.pn) + '"' : 'data-do="go" data-tab="' + g.tab + '" data-sel="' + esc(g.sel) + '"';
    return '<button type="button" class="fund-link" data-fund="rr" ' + at + '>' + esc(p[0]) + '</button>';
  }
  // What to fix, and the note from the approver. Shared by every program's Review tab.
  function issuesHtml(F, rv) {
    var a = F.ctx.app, html = '';
    function group(list) {
      var by = {}; list.forEach(function (x) { (by[x[0]] = by[x[0]] || []).push(x[1]); });
      return Object.keys(by).map(function (k) { return '<div class="fund-check"><strong>' + esc(k) + '</strong><ul class="fund-list">' + by[k].map(function (parts) { return '<li>' + parts.map(partHtml).join('') + '</li>'; }).join('') + '</ul></div>'; }).join('');
    }
    if (a.data && a.data.review && a.data.review.note && a.status !== 'approved') html += '<div class="fund-warn"><strong>Returned by ' + esc(a.data.review.by) + ':</strong> ' + esc(a.data.review.note) + '</div>';
    if (rv.stop.length) html += '<div class="tic-section"><div class="tic-section-h">Fix before approval</div>' + group(rv.stop) + '</div>';
    if (rv.warn.length) html += '<div class="tic-section"><div class="tic-section-h">Worth checking</div>' + group(rv.warn) + '</div>';
    return html;
  }
  // The funder has it: nothing left to fix, and the files can still be downloaded.
  function sent(F) { return ['submitted', 'awarded', 'declined', 'withdrawn'].indexOf(F.ctx.app.status) !== -1; }
  var AGAIN = '<p class="fund-note">This application has been submitted. See the Tracking tab for what happens next. Files downloaded now are made again from the app, so keep the copy you sent as your record.</p>';
  // Send, approve, return or reopen. Downloads are added by the program itself.
  function approvalHtml(F, rv, readThrough) {
    var a = F.ctx.app, st = a.status, html = '';
    if (st === 'draft') html += '<div class="tic-section"><div class="tic-section-h">Approval</div><p class="fund-note">' + (rv.stop.length ? 'Fix the items above, then send the application for approval.' : 'Everything CMHC needs from the app is here. Send it for approval to unlock the downloads.') + '</p>'
      + (F.ctx.edit ? btn('send', 'Send for approval', rv.stop.length ? ' disabled' : '', 'btn-primary') : '') + '</div>';
    if (st === 'in_review') html += '<div class="tic-section"><div class="tic-section-h">Approval</div><p class="fund-note">Sent by ' + esc((a.data.sent && a.data.sent.by) || a.updated_by || '') + '. Read through ' + readThrough + ' before you decide.</p>'
      + (F.ctx.canApprove ? '<textarea class="tic-textarea" id="rr_note" maxlength="1000" aria-label="Note to staff" placeholder="Note to staff, needed if you return it"></textarea><div class="fund-actions">' + btn('approve', 'Approve', rv.stop.length ? ' disabled' : '', 'btn-primary') + btn('return', 'Return to staff') + '</div>'
        : (F.ctx.canManage ? btn('reopen', 'Take back to edit') : '')) + '</div>';
    return html;
  }
  function reviewHtml(F) {
    var gone = sent(F), rv = gone ? { stop: [], warn: [] } : review(F), a = F.ctx.app, d = F.data;
    var total = d.homes.reduce(function (t, h) { return t + homeTotal(h); }, 0), files = Math.ceil(d.homes.length / HOMES_PER_FILE);
    var html = '<dl class="fund-facts"><dt>Homes</dt><dd>' + d.homes.length + '</dd><dt>Repair costs</dt><dd>' + money(total) + '</dd><dt>Amount requested</dt><dd>' + money(amount(F)) + '</dd></dl>'
      + issuesHtml(F, rv) + approvalHtml(F, rv, 'Homes and Answers');
    if (a.status === 'approved' || gone) {
      html += '<div class="tic-section"><div class="tic-section-h">' + (gone ? 'Submitted' : 'Download and submit') + '</div>' + (gone ? AGAIN : '') + '<p class="fund-note">Approved by ' + esc((a.data.approval && a.data.approval.by) || '') + (gone ? '.' : '. Open each file and check it, then attach the checklist and your signed Preliminary Agreement in CMHC’s portal and submit.') + '</p><div class="fund-actions">';
      for (var f = 0; f < files; f++) html += btn('xlsx', files > 1 ? 'CMHC checklist, ' + homeRange(f, d.homes.length) : 'CMHC checklist (Excel)', ' data-f="' + f + '"' + (rv.stop.length ? ' disabled' : ''), 'btn-primary');
      html += btn('pdf', 'Portal answers (PDF)', rv.stop.length ? ' disabled' : '') + '</div>'
        + (files > 1 ? '<p class="fund-note">CMHC’s checklist holds ' + HOMES_PER_FILE + ' homes, so there is more than one file. “Remaining allocation” in each file counts only the homes in that file.</p>' : '') + (F.ctx.canManage && !gone ? '<p class="fund-note">Need a change? Editing it means approving it again.</p>' + btn('reopen', 'Edit application') : '') + '</div>';
    }
    return html;
  }
  function render(F, tab) { return tab === 'homes' ? homesHtml(F) : tab === 'answers' ? answersHtml(F) : reviewHtml(F); }
  function refreshBadges(F) {
    document.querySelectorAll('#fundModal [data-rr-badge]').forEach(function (b) {
      var x = badge(F, b.getAttribute('data-rr-badge'), b.hasAttribute('data-opt'));
      b.textContent = x[0]; b.className = 'fund-badge' + (x[1] ? ' is-' + x[1] : '');
    });
  }
  // Refresh labels without rebuilding the inputs, so nobody loses their place.
  function refresh(F) {
    var m = document.getElementById('fundModal'), rv = review(F);
    refreshBadges(F);
    m.querySelectorAll('[data-rr-status]').forEach(function (s) { s.textContent = homeStatus(F, +s.getAttribute('data-rr-status'), rv); });
    m.querySelectorAll('input[data-rr$=".checked"]').forEach(function (c) { c.checked = !!at(F, c.getAttribute('data-rr')).o.checked; });
    m.querySelectorAll('[data-rr-inv]').forEach(function (n) {
      var t = inventoryNote(F.data.homes[+n.getAttribute('data-rr-inv')]);
      n.hidden = !t; n.firstChild.textContent = t;
    });
    var amt = document.getElementById('fa_amount'); if (amt) amt.value = moneyInput(amount(F));
  }

  // ---- edits ----------------------------------------------------------------
  // Returns true when the change belonged to this form.
  function edited(F, t) {
    var q = t.getAttribute('data-rr-q'), n = t.getAttribute('data-rr-qn'), path = t.getAttribute('data-rr');
    if (q) { F.data.q[q] = { a: t.value, n: (F.data.q[q] && F.data.q[q].n) || '' }; F.ctx.rerender(); F.ctx.focus('[data-rr-q="' + q + '"]'); return true; }
    if (n) { F.data.q[n] = { a: answer(F, n).a, n: t.value }; return true; }
    if (!path) return t.hasAttribute('data-rr-pick');
    var x = at(F, path), home = /^homes\.(\d+)\./.exec(path), h = home && F.data.homes[+home[1]];
    if (x.k === 'checked') { x.o.checked = t.checked; x.o.checkedBy = t.checked ? F.ctx.me() + ', ' + F.ctx.today() : ''; refresh(F); return true; }
    x.o[x.k] = t.hasAttribute('data-fund-money') ? (num(t.value) || '') : t.value;
    if (x.o.src) delete x.o.src[x.k];
    if (x.k === 'income') { x.o.incomeBy = t.value ? F.ctx.me() : ''; x.o.incomeAt = t.value ? F.ctx.today() : ''; }
    if (x.k === 'work') delete x.o.flag;
    if (h) { h.checked = false; h.checkedBy = ''; }
    if (x.k === 'loc') {   // each location has its own list of work
      if ((WORK[x.o.loc] || []).indexOf(x.o.work) === -1) { x.o.work = ''; delete x.o.src.work; }
      F.ctx.rerender(); F.ctx.focus('[data-rr="' + path + '"]');
    } else if (x.k === 'work' || x.k === 'income') { F.ctx.rerender(); F.ctx.focus('[data-rr="' + path + '"]'); }
    refresh(F);
    return true;
  }
  function addHomes(F, ids) {
    ids.forEach(function (id) {
      var u = units().find(function (x) { return x.id === id; }); if (!u) return;
      F.data.homes.push(buildHome(F, u));
      var ins = F.inspections[id], v = F.data.visit;
      if (ins && !v.by && !v.date) {
        v.by = ins.inspector_name || ''; v.role = ins.inspector_role && window.CLFN_PERMS ? CLFN_PERMS.roleLabel(ins.inspector_role) || ins.inspector_role : ''; v.date = ins.inspection_date || '';
        v.src = { by: 'check', role: 'check', date: 'check' };
      }
    });
    F.picking = false;
  }

  // ---- sending answers back to Inventory --------------------------------------
  // Only facts about the building, and only where Inventory is blank. `rec` is the
  // unit as this page loaded it, or the latest row when saving.
  function missingInInventory(h, rec) {
    var out = [], set = {}, gps = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(h.gps || '');
    if (!rec) return { names: out, set: set };
    var postal = /^([A-Za-z]\d[A-Za-z])[ -]?(\d[A-Za-z]\d)$/.exec(String(h.postal || '').trim());
    if (!rec.postal && postal) { set.postal = (postal[1] + ' ' + postal[2]).toUpperCase(); out.push(['postal code', set.postal]); }
    if (!rec.lotNumber && String(h.lot || '').trim()) { set.lotNumber = h.lot.trim(); out.push(['lot number', set.lotNumber]); }
    if (rec.latitude == null && rec.longitude == null && gps && Math.abs(+gps[1]) <= 90 && Math.abs(+gps[2]) <= 180) {
      set.latitude = +gps[1]; set.longitude = +gps[2]; out.push(['GPS location', gps[1] + ', ' + gps[2]]);
    }
    // Inventory has no match for CMHC's other building types.
    var type = { 'Single Dwelling': ['detached unit', 'Detached'], 'Duplex': ['duplex unit', 'Duplex'] }[h.type];
    if (!rec.type && type) { set.type = type[0]; out.push(['building type', type[1]]); }
    return { names: out, set: set };
  }
  function inventoryNote(h) {
    var names = missingInInventory(h, unitOf(h)).names.map(function (n) { return n[0]; }), last = names.pop();
    return last ? 'Inventory doesn’t have this home’s ' + (names.length ? names.join(', ') + ' or ' : '') + last + '.' : '';
  }
  async function saveToInventory(F, h, b) {
    var u = unitOf(h), path = 'housing_units?id=eq.' + encodeURIComponent(h.unitId);
    if (!u || b.disabled) return;
    b.disabled = true;
    try {
      // Re-read first and write only the blanks, so nobody else's change is undone.
      var latest = async function () {
        var rows = await F.ctx.rest(path + '&select=type,latitude,longitude,data');
        if (!rows || !rows[0]) throw new Error('unit not found');
        var r = rows[0], data = r.data || {};
        return { data: data, see: Object.assign({}, data, { type: r.type, latitude: r.latitude != null ? r.latitude : data.latitude, longitude: r.longitude != null ? r.longitude : data.longitude }) };
      };
      var now = await latest(), miss = missingInInventory(h, now.see);
      if (!miss.names.length) { Object.assign(u, pickKnown(now.see)); refresh(F); F.ctx.toast('Inventory already has these details. Nothing was changed.'); return; }
      if (!await showConfirm({ title: 'Save to Inventory?', message: 'This fills in blanks on ' + esc(shortAddr(u)) + '’s record. Nothing already there is replaced.<br><br>'
        + miss.names.map(function (n) { return '<strong>' + esc(n[0].charAt(0).toUpperCase() + n[0].slice(1)) + ':</strong> ' + esc(n[1]); }).join('<br>'), confirmText: 'Save to Inventory' })) return;
      now = await latest(); miss = missingInInventory(h, now.see);
      var body = { data: Object.assign({}, now.data, miss.set) };
      ['type', 'latitude', 'longitude'].forEach(function (k) { if (k in miss.set) body[k] = miss.set[k]; });
      var done = miss.names.length ? await F.ctx.rest(path, { method: 'PATCH', headers: F.ctx.headers({ Prefer: 'return=representation' }), body: JSON.stringify(body) }) : [1];
      if (!done || !done.length) throw new Error('not permitted');
      Object.assign(u, pickKnown(now.see), miss.set);
      var said = miss.names.map(function (n) { return n[0]; }).join(', ');
      if (said && typeof auditEntry === 'function') auditEntry('UNIT:' + u.id, 'unit_edit', 'Filled in from ' + F.ctx.app.application_number + ': ' + said, window.currentRole);
      refresh(F);
      F.ctx.toast(said ? 'Saved to Inventory: ' + said + '.' : 'Inventory already has these details. Nothing was changed.');
    } catch (e) {
      console.error('[funding] save to inventory:', e);
      F.ctx.toast('Inventory wasn’t updated. Check your connection and that your account can edit homes, then try again.', 'error');
    } finally { b.disabled = false; }
  }
  function pickKnown(rec) {
    var out = {};
    ['postal', 'lotNumber', 'latitude', 'longitude', 'type'].forEach(function (k) { if (rec[k] != null && rec[k] !== '') out[k] = rec[k]; });
    return out;
  }

  // ---- AI: which CMHC choice fits each repair ---------------------------------
  // Anything that could identify the household is removed before it is sent.
  function scrub(text, h) {
    var u = unitOf(h) || {}, a = appFor(u) || {}, words = [h.occupant, u.assignedName, a.fn, a.ln, u.street, u.city].concat((a.habitants || []).map(function (p) { return (p.fn || '') + ' ' + (p.ln || ''); })).join(' ').split(/[^\p{L}'-]+/u);
    var keep = /^(and|the|road|street|drive|lane|avenue|north|south|east|west)$/i;
    var t = String(text || '').replace(/\S+@\S+/g, ' ').replace(/\+?\d[\d\s().-]{6,}\d/g, ' ')
      .replace(/\b\d+[a-z]?\s+(?:[\p{L}'-]+\s+){0,3}(?:road|rd|street|st|drive|dr|lane|ln|avenue|ave|crescent|cres|trail|way|court|crt)\b\.?/giu, ' ');
    words.forEach(function (w) { if (w.length > 1 && !keep.test(w)) t = t.replace(new RegExp('(^|[^\\p{L}])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?=$|[^\\p{L}])', 'giu'), '$1'); });
    return t.replace(/\s+/g, ' ').trim().slice(0, 300);
  }
  async function matchWithAi(F) {
    if (!aiOn() || F.busy) return;
    var jobs = [], choices = [];
    Object.keys(WORK).forEach(function (l) { WORK[l].forEach(function (w) { choices.push([l, w]); }); });
    F.data.homes.forEach(function (h) {
      h.repairs.forEach(function (r) {
        var staffChose = (r.loc && !r.src.loc) || (r.work && !r.src.work);
        if (r.desc && !staffChose && !h.checked) jobs.push({ h: h, r: r, body: { category: r.cat, work: scrub(r.desc, h) } });
      });
    });
    if (!jobs.length) { F.ctx.toast('Every repair has already been matched or checked by staff.'); return; }
    F.busy = true; F.ctx.rerender();
    var done = 0, failed = '';
    try {
      for (var i = 0; i < jobs.length; i += 15) {
        var batch = jobs.slice(i, i + 15);
        var res = await _aiCall({ type: 'funding_match', context: { choices: choices.map(function (c) { return c[0] + ': ' + c[1].trim(); }), repairs: batch.map(function (j) { return j.body; }) } });
        if (!res || !Array.isArray(res.matches)) { failed = (res && res.limit_reached) ? 'This month’s AI limit has been reached.' : 'AI matching isn’t available right now.'; break; }
        res.matches.forEach(function (m) {
          var j = batch[m.r], c = choices[m.c]; if (!j || !c) return;
          if ((j.r.loc && !j.r.src.loc) || (j.r.work && !j.r.src.work)) return;   // staff chose while we waited
          j.r.loc = c[0]; j.r.work = c[1]; j.r.src.loc = j.r.src.work = 'ai';
          if (m.flag) j.r.flag = String(m.flag).slice(0, 200); else delete j.r.flag;
          done++;
        });
      }
    } catch (e) { console.warn('[funding] AI match:', e); failed = 'AI matching isn’t available right now.'; }
    F.busy = false;
    if (done) F.ctx.dirty();
    F.ctx.rerender();
    F.ctx.toast(failed ? failed + ' The app’s own matches are still there to check.' : 'AI suggested a match for ' + plural(done, 'repair') + '. Check each one.', failed ? 'error' : 'info');
  }

  // ---- buttons --------------------------------------------------------------
  // From Review to the field that needs fixing.
  function goToField(F, b) {
    var sel = b.getAttribute('data-sel'), hm = /homes\.(\d+)\.|data-h(?:ome)?="(\d+)"/.exec(sel), home = hm && F.data.homes[+(hm[1] || hm[2])];
    if (home) F.openHomes[home.unitId] = true;
    F.ctx.goTo(b.getAttribute('data-tab'), sel);
  }
  // The approval buttons, the same for every program. Returns true when handled.
  function workflow(F, what, review) {
    if (what === 'send') F.ctx.status('in_review', { sent: { by: F.ctx.me(), at: new Date().toISOString() }, review: null }, 'funding_application_sent', 'Sent for approval.');
    else if (what === 'approve') { if (!review(F).stop.length) F.ctx.status('approved', { approval: { by: F.ctx.me(), at: new Date().toISOString() }, review: null }, 'funding_application_approved', 'Approved. The downloads are ready.'); }
    else if (what === 'return') {
      var note = document.getElementById('rr_note').value.trim();
      if (!note) { F.ctx.toast('Add a note so staff know what to change.', 'error'); document.getElementById('rr_note').focus(); return true; }
      F.ctx.status('draft', { review: { by: F.ctx.me(), at: new Date().toISOString(), note: note } }, 'funding_application_returned', 'Returned to staff.');
    }
    else if (what === 'reopen') F.ctx.status('draft', { approval: null }, 'funding_application_reopened', 'Open for editing.');
    else return false;
    return true;
  }

  async function act(F, b) {
    var what = b.getAttribute('data-do'), i = +b.getAttribute('data-h'), n = +b.getAttribute('data-r'), homes = F.data.homes, h = homes[i];
    var EDITS = ['pick-add', 'home-up', 'home-down', 'home-del', 'home-refill', 'repair-add', 'repair-del', 'ai', 'to-inventory'];
    if (EDITS.indexOf(what) !== -1 && !F.ctx.edit) return;
    if (what === 'go') return goToField(F, b);
    if (what === 'request') return F.ctx.leave('renos.html?sow=' + encodeURIComponent(b.getAttribute('data-unit')) + '&pn=' + encodeURIComponent(b.getAttribute('data-pn')));
    if (what === 'pick-open' || what === 'pick-close') { F.picking = what === 'pick-open'; F.ctx.rerender(); return; }
    if (what === 'pick-add') {
      var ids = [].slice.call(document.querySelectorAll('#fundModal [data-rr-pick]:checked')).map(function (c) { return c.getAttribute('data-rr-pick'); });
      if (!ids.length) { F.ctx.toast('Select at least one home.', 'error'); return; }
      addHomes(F, ids); F.ctx.dirty(); F.ctx.rerender();
      return matchWithAi(F);
    }
    if (what === 'ai') return matchWithAi(F);
    if (what === 'to-inventory') return saveToInventory(F, h, b);
    if (what === 'home-up' || what === 'home-down') { var to = i + (what === 'home-up' ? -1 : 1); homes[i] = homes[to]; homes[to] = h; }
    else if (what === 'home-del') { if (!await showConfirm({ title: 'Remove this home?', message: 'Its answers are removed from this application. The home’s own records don’t change.', confirmText: 'Remove', danger: true })) return; homes.splice(i, 1); if (!homes.length) F.picking = true; }
    else if (what === 'home-refill') {
      var u = unitOf(h); if (!u) { F.ctx.toast('This home is no longer in Inventory.', 'error'); return; }
      if (!await showConfirm({ title: 'Fill this home again?', message: 'This replaces everything entered for this home with the latest records. You’ll need to answer the income question again.', confirmText: 'Fill again' })) return;
      homes[i] = buildHome(F, u);
    }
    else if (what === 'repair-add') { h.repairs.push({ from: '', cat: '', desc: '', loc: '', work: '', details: '', mould: '', qty: '', cost: '', src: {} }); h.checked = false; }
    else if (what === 'repair-del') { h.repairs.splice(n, 1); h.checked = false; }
    else if (workflow(F, what, review)) return;
    else if (what === 'xlsx' || what === 'pdf') return download(F, what, +b.getAttribute('data-f') || 0, b);
    else return;
    F.ctx.dirty(); F.ctx.rerender();
  }

  // ---- CMHC's workbook --------------------------------------------------------
  // The sheet's own XML is edited so CMHC's dropdowns, formulas and protection
  // survive. SheetJS and similar libraries drop them.
  function xmlText(v) { return String(v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function cellRe(ref) { return new RegExp('<c r="' + ref + '"((?: [a-z]+="[^"]*")*)\\s*(?:/>|>([\\s\\S]*?)</c>)'); }
  function put(xml, ref, v) {
    if (v === '' || v == null) return xml;
    if (!cellRe(ref).test(xml)) throw new Error('cell ' + ref + ' missing from the template');
    return xml.replace(cellRe(ref), function (_, attrs) {
      attrs = attrs.replace(/ t="[^"]*"/, '');
      return typeof v === 'number' ? '<c r="' + ref + '"' + attrs + '><v>' + v + '</v></c>'
        : '<c r="' + ref + '"' + attrs + ' t="inlineStr"><is><t xml:space="preserve">' + xmlText(v) + '</t></is></c>';
    });
  }
  // Formula cells keep their formula; only the stored result is refreshed, for viewers that don't recalculate.
  function result(xml, ref, v) {
    return xml.replace(cellRe(ref), function (_, attrs, inner) {
      var f = /<f[\s\S]*?<\/f>/.exec(inner || ''); if (!f) throw new Error('formula ' + ref + ' missing from the template');
      return '<c r="' + ref + '"' + attrs.replace(/ t="[^"]*"/, '') + (typeof v === 'number' ? '>' : ' t="str">') + f[0] + '<v>' + (typeof v === 'number' ? v : xmlText(v)) + '</v></c>';
    });
  }
  function yn(v) { return v === 'No' ? 'No ' : v; }   // CMHC's list has a trailing space
  function serial(d) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d || ''); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000 + 25569 : ''; }
  async function workbook(F, part) {
    var d = F.data, homes = d.homes.slice(part * HOMES_PER_FILE, (part + 1) * HOMES_PER_FILE), JSZip = await window.loadJsZip();
    var r = await fetch(TEMPLATE); if (!r.ok) throw new Error('template HTTP ' + r.status);
    var zip = await JSZip.loadAsync(await r.arrayBuffer());
    var head = { B6: F.ctx.profileValue('legalName'), F6: d.visit.by, L6: d.visit.role, O6: serial(d.visit.date), B8: num(d.allocation) };
    var left = num(d.allocation) - homes.reduce(function (t, h) { return t + homeTotal(h); }, 0);
    for (var i = 0; i < HOMES_PER_FILE; i++) {
      var file = 'xl/worksheets/sheet' + (i ? i + 2 : 1) + '.xml', x = await zip.file(file).async('string'), h = homes[i];
      Object.keys(head).forEach(function (c) { x = i ? result(x, c, head[c]) : put(x, c, head[c]); });
      x = result(x, 'L8', left);
      if (h) {
        var cells = { B12: [h.address, h.postal].filter(Boolean).join('  '), H12: h.owner, N12: h.type, B14: h.occupant, H14: h.senior, N14: yn(h.income), B16: [h.lot && 'Lot ' + h.lot, h.gps].filter(Boolean).join(', '), R41: yn(d.overAllocation), R42: yn(d.overMax) };
        h.repairs.slice(0, MAX_REPAIRS).forEach(function (p, n) {
          var row = 20 + n;
          cells['B' + row] = p.loc; cells['D' + row] = p.work; cells['L' + row] = p.details; cells['N' + row] = yn(p.mould); cells['O' + row] = p.qty; cells['R' + row] = num(p.cost);
          if (row >= 30) x = x.replace(new RegExp('(<row r="' + row + '"[^>]*?) hidden="1"'), '$1');
        });
        Object.keys(cells).forEach(function (c) { x = put(x, c, cells[c]); });
        x = result(x, 'R40', homeTotal(h));
      }
      zip.file(file, x, { createFolders: false });
    }
    var wb = await zip.file('xl/workbook.xml').async('string');
    zip.file('xl/workbook.xml', wb.replace(/<calcPr([^>]*?)\/>/, '<calcPr$1 fullCalcOnLoad="1"/>'), { createFolders: false });
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  async function portalPdf(F) {
    var J = await window.loadJsPdf({ autotable: true }), doc = new J({ unit: 'mm', format: 'letter' }), d = F.data, a = F.ctx.app, y = 18;
    function table(title, rows) {
      if (y > 235) { doc.addPage(); y = 18; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(11); doc.text(title, 14, y);
      doc.autoTable({ startY: y + 2, theme: 'grid', body: rows, styles: { fontSize: 9, cellPadding: 1.8 }, columnStyles: { 0: { cellWidth: 70, fontStyle: 'bold' } }, margin: { left: 14, right: 14 }, rowPageBreak: 'avoid' });
      y = doc.lastAutoTable.finalY + 9;
    }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.text('RRAP portal answers', 14, y); y += 6;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9);
    doc.text(doc.splitTextToSize(a.application_number + ' for ' + F.ctx.profileValue('legalName') + '. Type these into CMHC\'s portal. This page is for staff and is not part of the application. It contains personal information.', 185), 14, y); y += 13;
    table('Project', [['Project name', a.title], ['Amount requested', money(amount(F))]]);
    table('Questions', QUESTIONS.map(function (q) { var x = answer(F, q.k); return [q.q, x.a + (x.a === 'No' && x.n ? '. ' + x.n : '')]; }).concat([['Bank account on file with CMHC?', 'Answer in the portal. Don\'t write account numbers here.']]));
    d.homes.forEach(function (h, i) {
      var u = unitOf(h) || {};
      table('Home ' + (i + 1), [['Building name (principal occupant)', h.occupant], ['Building type', h.type], ['Address', h.address], ['Street number', String(u.num || '')], ['Street name', String(u.street || '')],
        ['Municipality', u.city || ''], ['Province', u.province || ''], ['Postal code', h.postal], ['Lot number', h.lot || ''], ['Latitude and longitude', h.gps || ''], ['Land identifier', 'Not in the app']].map(function (r) { return [r[0], r[1] || 'Not on file']; }));
    });
    var pages = doc.getNumberOfPages();
    for (var p = 1; p <= pages; p++) { doc.setPage(p); doc.setFontSize(8); doc.text('Page ' + p + ' of ' + pages, 14, 272); }
    return doc.output('blob');
  }
  function download(F, what, part, b) {
    if (!sent(F) && (F.ctx.app.status !== 'approved' || review(F).stop.length)) return;
    return saveFile(F, b, what === 'pdf' ? '_Portal_Answers.pdf' : '_RRAP_Checklist' + (F.data.homes.length > HOMES_PER_FILE ? '_' + (part + 1) : '') + '.xlsx',
      function () { return what === 'pdf' ? portalPdf(F) : workbook(F, part); });
  }
  async function saveFile(F, b, name, make) {
    var label = b.textContent; b.disabled = true; b.textContent = 'Preparing…';
    try {
      var blob = await make(), link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = F.ctx.app.application_number + name;
      document.body.appendChild(link); link.click(); link.remove();
      setTimeout(function () { URL.revokeObjectURL(link.href); }, 10000);
      F.ctx.audit('funding_application_exported', link.download);
    } catch (e) { console.error('[funding] export:', e); F.ctx.toast('The file couldn’t be made. Check your connection and try again.', 'error'); }
    b.disabled = false; b.textContent = label;
  }

  // Shared with the other program forms (funding-s95.js), which load after this file.
  window.FUNDING_KIT = { esc: esc, num: num, money: money, moneyInput: moneyInput, plural: plural, pick: pick, at: at, input: input, select: select, btn: btn, dis: dis, tipHtml: tipHtml,
    refreshBadges: refreshBadges, issuesHtml: issuesHtml, approvalHtml: approvalHtml, sent: sent, AGAIN: AGAIN, workflow: workflow, goToField: goToField, saveFile: saveFile, put: put, serial: serial };
  window.FUNDING_FORMS = window.FUNDING_FORMS || {};
  window.FUNDING_FORMS['cmhc-rrap'] = { key: 'rrap', intro: 'Add homes and the app fills in the application from your records. Staff check it, then submit it in the funder’s portal.', amountLabel: 'Amount requested (from the homes)',
    tabs: [['homes', 'Homes'], ['answers', 'Answers'], ['review', 'Review']], open: open, load: load, render: render, refresh: refresh, edited: edited, act: act, amount: amount };
}());
