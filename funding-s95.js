/* ============================================================
 * funding-s95.js - CMHC Section 95 application (Phase FN 4)
 * Fills CMHC's "Section 95 Budget Take-Up Form" workbook from a Capital
 * Project, its lots and units, and the nation profile.
 *
 * Plugs into funding-init.js through window.FUNDING_FORMS['cmhc-section-95'],
 * and uses the shared fields and approval steps from funding-rrap.js
 * (window.FUNDING_KIT), which must load first.
 * Everything lives in housing_funding_applications.data.s95.
 *
 * CMHC's blank workbook is templates/section-95-2025.xlsx, with CMHC staff names
 * and file properties removed because this repo is public. CMHC changes it every
 * year: add the new one there and update BUILT_IN. Until then staff can add it
 * themselves (kept in the Nation's storage).
 * Nothing here names a cell. readForm() finds each answer
 * by CMHC's own label, and reads the dropdown lists, interest rates and minimum
 * rents from the same file. A form whose labels can't be found is refused.
 *
 * Rules: code fills the facts and AI is not used. The app previews CMHC's
 * subsidy calculation; CMHC's workbook does the real one. No bank details.
 * ============================================================ */

'use strict';

(function () {
  var K = window.FUNDING_KIT, esc = K.esc, num = K.num, money = K.money;
  var BUILT_IN = { builtIn: true, path: 'templates/section-95-2025.xlsx', name: 'CMHC 2025-26', year: 2025, at: '' };
  var MAX_HOMES = 40, MAX_FILE = 8 * 1024 * 1024;
  var NOT_HOMES = ['admin_building', 'band_building', 'commercial_building'];

  // [key, start of CMHC's label without its number, our wording if different]
  var FEES = [['interest', 'Interest on Advances'], ['architect', 'Architect and/or Engineering Fees'], ['consultant', 'Consultant Fees'], ['legal', 'Legal Charges'], ['audit', 'Audit Charges'], ['inspection', 'Code Compliance Inspection Fees'], ['feeOther', 'Other']];
  var BUILDING = [['site', 'Site Preparation (Including Driveways)'], ['building', 'Building Construction Cost or Purchase price if existing building', 'Building cost, or purchase price'], ['rehab', 'Rehabilitation/Conversion Costs'], ['appliances', 'Stoves / Refrigerators / Laundry Equipment'], ['furnishings', 'Hard Furnishings (attach details)', 'Hard furnishings (attach details)'], ['landscaping', 'Landscaping']];
  var SERVICING = [['water', 'Water'], ['sewer', 'Sewer'], ['electrical', 'Electrical'], ['gas', 'Gas']];
  var OTHER_COST = [['contingency', 'Contingency'], ['capitalized', 'Plus Capitalized Operating Expenses', 'Operating costs while building (taxes, utilities, insurance)'], ['revenuePrior', 'Less: Revenue Prior to IAD (Attach Details)', 'Revenue before completion (subtracted)']];
  var EQUITY = [['cash', 'First Nation Funds (cash)'], ['labour', 'First Nation Labour or Other Labour Programs'], ['isc', 'ISC Housing Funds']];
  var OPERATING = [['opInsurance', 'Insurance'], ['opAdmin', 'Administration (salaries, office operation, bank charges)'], ['opMaintenance', 'Maintenance (includes janitorial)'], ['opUtilities', 'Utilities (electricity, gas, oil)'], ['opWater', 'water', 'Water'], ['opSewer', 'sewer', 'Sewer'], ['opTax', 'Tax levies'], ['opGarbage', 'Garbage'], ['opSnow', 'Snow removal'],
    ['opCounselor', 'Tenant Counsel', 'Tenant counsellor'], ['opAudit', 'Audit/Legal fees'], ['opReserve', 'Replacement Reserve (annual allocation to reserve)', 'Replacement reserve'], ['opContingency', 'Contingency']];

  // Tool tips on the Costs tab. Explain the term; leave CMHC's amounts and limits
  // to the form itself, which changes each year.
  var TIPS = {
    sum: ['<strong>Total cost</strong> is everything it takes to build, less any revenue before completion. Take off the Nation’s share and the rest is the <strong>loan</strong>.', 'The <strong>yearly subsidy</strong> is the loan payment plus operating costs, minus rent and other revenue. The <strong>lifetime subsidy</strong> is that amount for every home, over all the years of the loan, with CMHC’s adjustment. It has to fit within CMHC’s allocation.'],
    initial: ['The most CMHC will pay in subsidy for this project over the life of the loan. It’s in your allocation letter. It isn’t the cost of construction.'],
    revised: ['Use this only if CMHC changed your allocation after the first letter. The app then compares the project with this amount instead.'],
    interest: ['Interest the lender charges on money you draw while the homes are being built, before regular loan payments start.'],
    architect: ['Design, drawings and engineering, including stamped plans and geotechnical or structural work.'],
    consultant: ['Outside help with planning or managing the project, such as a development consultant or project manager.'],
    legal: ['A lawyer’s fees for the project, such as contracts and loan documents.'],
    audit: ['The cost of an accountant’s audit of the project’s building costs. Yearly audits go under operating costs.'],
    inspection: ['Inspections that confirm the homes meet the building code as they are built.'],
    feeOther: ['Project fees that don’t fit the lines above, such as permits or surveys. Keep a note of what they are in case CMHC asks.'],
    site: ['Getting the lot ready to build: clearing, digging, fill, grading and driveways. Water, sewer, electrical and gas lines go under Site servicing.'],
    building: ['The contract price to build the homes. If you’re buying an existing building, enter the purchase price.', 'If an RFQ linked to the project has been awarded, the app suggests that amount. Check that it doesn’t include costs you also enter on other lines.'],
    rehab: ['Work to repair an existing building or turn it into homes. Leave this blank for new construction.'],
    appliances: ['Stoves, fridges, washers and dryers the project buys. Leave out any that are already in the builder’s price.'],
    furnishings: ['Furnishings and fixtures paid for by the project that aren’t in the builder’s price. CMHC asks for a list of them with the application. If you aren’t sure an item belongs here, ask CMHC.'],
    landscaping: ['Topsoil, sod, seeding, planting, walkways and fencing.'],
    water: ['Bringing water to the homes, such as a connection to the main line or a well.'],
    sewer: ['Taking waste water away, such as a connection to the main line or a septic system.'],
    electrical: ['Bringing power from the line to the homes. Wiring inside the homes belongs in the building cost.'],
    gas: ['Bringing a gas line to the homes. Leave it blank if they won’t use gas.'],
    contingency: ['Money set aside for surprises while building. CMHC’s form limits it to a share of the building and site servicing costs.'],
    capitalized: ['Property costs you pay before anyone moves in, such as insurance, utilities and taxes during construction. Costs after that go under Yearly operating costs.'],
    revenuePrior: ['Rent or other income the project receives before regular loan payments start. CMHC calls that date the Interest Adjustment Date (IAD). It lowers the loan, so enter it as a plain number. CMHC asks for details with the application.'],
    cash: ['Money the Nation is putting in from its own funds. It lowers the loan.'],
    labour: ['The value of work paid for by the Nation or a training or wage program, rather than by the loan. Count it here only if the same work is included in the costs above.'],
    isc: ['Indigenous Services Canada housing money going into this project. If the Capital Project lists an ISC grant, the app suggests that amount.'],
    lender: ['Choose CMHC’s direct loan, or an external lender such as a bank. With an external lender, also enter its name and interest rate.'],
    years: ['How long the Nation takes to pay back the loan. A longer loan lowers each payment, but the subsidy runs for more years, so the lifetime subsidy usually goes up.'],
    lenderName: ['The bank or other lender giving the loan.'],
    lenderRate: ['The yearly rate the lender has quoted. If it’s higher than CMHC’s rate, the subsidy is worked out with CMHC’s rate.'],
    advances: ['Choose Yes if the Nation will draw the loan in stages during construction instead of all at once at the end. Interest builds up on each draw until construction ends.'],
    rent: ['The monthly rent counted for one home of this size. CMHC sets a minimum and you can enter a higher amount. Higher rent lowers the subsidy.'],
    otherRev: ['Monthly income from the whole project besides rent, such as laundry or parking. It lowers the subsidy.'],
    otherAmount: ['Any other monthly income from the whole project. Say what it is in the next box.'],
    otherWhat: ['A few words naming the other income, such as “Storage rental”.'],
    opInsurance: ['The yearly insurance premium for one home.'],
    opAdmin: ['One home’s share of housing staff pay, office costs and bank charges for a year.'],
    opMaintenance: ['Yearly upkeep for one home, such as small repairs, furnace service and cleaning. Put large replacements under Replacement reserve.'],
    opUtilities: ['Electricity, gas and oil the Nation pays for one home in a year. Leave out bills that tenants pay themselves.'],
    opWater: ['Water costs the Nation pays for one home in a year.'],
    opSewer: ['Sewer or septic costs the Nation pays for one home in a year.'],
    opTax: ['Local levies or service charges for one home in a year, if there are any.'],
    opGarbage: ['Garbage pickup for one home in a year.'],
    opSnow: ['Snow clearing for one home in a year.'],
    opCounselor: ['One home’s share of the yearly cost of a person who helps tenants with things like home care and rent.'],
    opAudit: ['One home’s share of the yearly audit and any legal costs.'],
    opReserve: ['Money set aside each year for things that wear out, such as roofs, furnaces and appliances.'],
    opContingency: ['A small yearly allowance for surprises. CMHC’s form limits it to a share of the other operating costs.']
  };

  // Planning details, one column per home. [CMHC's label, [[key, our label, type], ...]]
  // type: l = list, n = number, $ = money, t = text. A * marks answers CMHC needs.
  var PLAN = [
    [/^a\. Building Identifier/, [['address', 'Street and/or lot', 't']]],
    [/^b\. Location of Land/, [['land', 'Land identifier', 't']]],
    [/^c\. GPS/, [['lat', 'Latitude', 't'], ['lng', 'Longitude', 't']]],
    [/^Square Footage/, [['sqft', 'Size in square feet', 'n*']]],
    [/^Project Type/, [['ptype', 'Project type', 'l*']]],
    [/^Building Type/, [['btype', 'Building type', 'l*']]],
    [/^Number of Stor/, [['storeys', 'Number of storeys', 'l*']]],
    [/^Unit Type/, [['utype', 'Unit type', 'l*'], ['above', 'Bedrooms above ground', 'l*']]],
    [/^Level - /, [['level', 'Basement, crawlspace or skirting', 'l*']]],
    [/^Foundation/, [['found1', 'Foundation', 'l*'], ['found2', 'Second foundation type', 'l']]],
    [/^Site Servicing/, [['serv1', 'Site servicing', 'l*'], ['serv2', 'Second service', 'l'], ['serv3', 'Third service', 'l']]],
    [/^Structure Type/, [['struct1', 'Structure', 'l*'], ['struct2', 'Second structure type', 'l']]],
    [/^Construction Type/, [['ctype', 'Construction type', 'l*']]],
    [/^Utilities/, [['util', 'Utilities', 'l*']]],
    [/^Heating System/, [['heat', 'Heating system', 'l*'], ['heatNote', 'Heating comments', 't']]],
    [/^Fuel Type/, [['fuel', 'Fuel', 'l*']]],
    [/^Roofing/, [['roof', 'Roofing', 'l*']]],
    [/^Exterior Finish/, [['ext', 'Exterior finish', 'l*']]],
    [/four-piece bathrooms/, [['baths', 'Four-piece bathrooms (homes with 3 or more bedrooms)', 'l'], ['bathCost', 'Cost of each extra bathroom', '$']]],
    [/structural insulated panels/, [['sipArea', 'Insulated panel (SIP) walls: square feet', 'n'], ['sipCost', 'Insulated panel (SIP) walls: cost', '$']]],
    [/insulated concrete forms/, [['icfArea', 'Insulated concrete (ICF) walls: square feet', 'n'], ['icfCost', 'Insulated concrete (ICF) walls: cost', '$']]],
    [/barrier-free/, [['barrier', 'Barrier-free changes', 'l'], ['barrierNote', 'Barrier-free comments', 't']]],
    [/screw piles/, [['piles', 'Number of screw piles', 'n'], ['pileCost', 'Cost of each pile', '$']]],
    [/EGH80/, [['egh', 'Cost to reach EnerGuide 80', '$']]],
    [/R2000/, [['r2000', 'Cost to reach R-2000', '$'], ['r2000Note', 'R-2000 comments', 't']]],
    [/ready to move/, [['rtm', 'Cost to move a ready-to-move home', '$'], ['rtmNote', 'Moving comments', 't']]],
    [/flood area/, [['flood', 'Flood area cost', '$'], ['floodNote', 'Flood area comments', 't']]],
    [/rainscreen/, [['rain', 'Rainscreen cost', '$'], ['rainNote', 'Rainscreen comments', 't']]],
    [/^COMMENTS/, [['note', 'Comments about this home', 't']]]
  ];
  var ESA_COST = /phase 1 environmental site/;
  var OWN = ['address', 'land', 'lat', 'lng', 'utype', 'above', 'baths', 'note'];   // never copied to other homes

  // Supporting documents: [key, CMHC's label, question, needed when]
  var DOCS = [
    ['takeup', /Section 95 Budget Take-Up Form/], ['planning', /^2 - Project Planning Details/],
    ['map', /Community Map/, 'Community map showing the lots are on reserve', 'always'],
    ['iaa', /Project Description Form/, 'Environmental review project description form, signed', 'always'],
    ['esa', /Environmental Site Assessment/, 'Environmental site assessment (7 or more connected homes or lots)'],
    ['acq', /^Acquisition:/, 'Purchase agreement, how the price was set, and building condition assessment', 'Acquisition'],
    ['rehab', /^Rehabilitation:/, 'Building condition assessment, scope of work and costs for the rehabilitation', 'Rehabilitation'],
    ['conv', /^Conversion:/, 'Building condition assessment, scope of work and costs for the conversion', 'conversion'],
    ['pledge', /Subsidy as Pledge/, 'Last 2 years of audited statements (only if the subsidy will be pledged as security)'],
    ['alt', /Alternative Types of Loan Security/, 'Documents for another type of loan security'],
    ['nbcc', /National Building Code/, 'Building code confirmation (4 or more storeys, over 600 square metres)']
  ];
  var DOC_ENDS = /^(\*$|IF APPLICABLE|Projects with Acquisition|Comments)/;

  // ---- reading CMHC's workbook -----------------------------------------------
  function colNum(c) { return c.split('').reduce(function (n, x) { return n * 26 + x.charCodeAt(0) - 64; }, 0); }
  function colName(n) { var s = ''; while (n) { s = String.fromCharCode(65 + (n - 1) % 26) + s; n = Math.floor((n - 1) / 26); } return s; }
  function ref(r) { var m = /^\$?([A-Z]+)\$?(\d+)$/.exec(r); return { c: colNum(m[1]), r: +m[2] }; }
  function box(range) { var p = range.split(':'), a = ref(p[0]), b = ref(p[1] || p[0]); return { c1: a.c, r1: a.r, c2: b.c, r2: b.r }; }
  function within(b, c, r) { return c >= b.c1 && c <= b.c2 && r >= b.r1 && r <= b.r2; }
  function tags(node, name) { return [].slice.call(node.getElementsByTagNameNS('*', name)); }
  function clean(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }
  function bare(v) { return clean(v).replace(/^\d+(\.\d+)?\.?\s+(?=\S)/, '').toLowerCase(); }   // "42.1 water" -> "water"
  function problem(text) { var e = /** @type {any} */ (new Error(text)); e.say = text; return e; }

  async function openWorkbook(blob) {
    var JSZip = await window.loadJsZip(), zip;
    try { zip = await JSZip.loadAsync(blob); } catch (e) { throw problem('That file isn’t an Excel workbook.'); }
    async function xml(path) {
      var f = zip.file(path); if (!f) return null;
      return new DOMParser().parseFromString(await f.async('string'), 'application/xml');
    }
    var wb = await xml('xl/workbook.xml'), rels = await xml('xl/_rels/workbook.xml.rels'), styles = await xml('xl/styles.xml'), strings = await xml('xl/sharedStrings.xml');
    if (!wb || !rels || !styles) throw problem('That file isn’t an Excel workbook.');
    var target = {}, files = {};
    tags(rels, 'Relationship').forEach(function (r) { target[r.getAttribute('Id')] = 'xl/' + r.getAttribute('Target').replace(/^\/?(xl\/)?/, ''); });
    tags(wb, 'sheet').forEach(function (s) { files[clean(s.getAttribute('name'))] = target[s.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')]; });
    var open = tags(tags(styles, 'cellXfs')[0], 'xf').map(function (x) { var p = tags(x, 'protection')[0]; return !!p && p.getAttribute('locked') === '0'; });
    var text = strings ? tags(strings, 'si').map(function (si) { return tags(si, 't').filter(function (t) { return t.parentNode.localName !== 'rPh'; }).map(function (t) { return t.textContent; }).join(''); }) : [];
    return {
      zip: zip, names: Object.keys(files),
      sheet: async function (re) {
        var name = Object.keys(files).find(function (n) { return re.test(n); }), doc = name && await xml(files[name]);
        if (!doc) throw problem('This isn’t CMHC’s Section 95 Budget Take-Up Form: a page it should have is missing.');
        var S = { file: files[name], cells: {}, list: [], merges: tags(doc, 'mergeCell').map(function (m) { return box(m.getAttribute('ref')); }), checks: [] };
        tags(doc, 'c').forEach(function (c) {
          var at = ref(c.getAttribute('r')), v = tags(c, 'v')[0], t = c.getAttribute('t'), val = v ? v.textContent : (t === 'inlineStr' ? c.textContent : '');
          if (t === 's') val = text[+val] || ''; else if (val !== '' && (!t || t === 'n')) val = Number(val);
          var cell = { c: at.c, r: at.r, v: val, open: !!open[+(c.getAttribute('s') || 0)], f: tags(c, 'f').length > 0 };
          S.cells[c.getAttribute('r')] = cell; S.list.push(cell);
        });
        tags(doc, 'dataValidation').forEach(function (d) {
          if (d.getAttribute('type') !== 'list') return;
          var f = tags(d, 'formula1')[0], sq = d.getAttribute('sqref') || (tags(d, 'sqref')[0] || {}).textContent || '';
          if (f) S.checks.push({ where: sq.trim().split(/\s+/).filter(Boolean).map(box), from: f.textContent.trim() });
        });
        return S;
      }
    };
  }
  function cellAt(S, c, r) { return S.cells[colName(c) + r]; }
  // A cell staff are meant to fill in: unlocked, and not hidden inside a merged block.
  function isInput(S, cell) {
    return !!cell && cell.open && !cell.f && !S.merges.some(function (m) { return within(m, cell.c, cell.r) && (m.c1 !== cell.c || m.r1 !== cell.r); });
  }
  function labels(S, test) { return S.list.filter(function (x) { return typeof x.v === 'string' && x.v && test(clean(x.v)); }); }
  function label(S, re) { return labels(S, function (v) { return re.test(v); })[0]; }
  function name(x) { return x && colName(x.c) + x.r; }
  function inRow(S, r, from, to) { return S.list.filter(function (x) { return x.r === r && x.c >= from && x.c <= (to || 9999) && isInput(S, x); }); }
  function under(S, lab) {   // the input cells directly below a heading
    if (!lab) return [];
    var m = S.merges.find(function (b) { return b.c1 === lab.c && b.r1 === lab.r; }) || { c2: lab.c, r2: lab.r };
    return inRow(S, m.r2 + 1, lab.c, m.c2).map(name);
  }
  function right(S, lab) { return lab ? inRow(S, lab.r, lab.c + 1).map(name) : []; }

  async function readForm(blob) {
    var wb = await openWorkbook(blob), T = await wb.sheet(/Take-?Up Form/i), P = await wb.sheet(/Planning Details/i), D = await wb.sheet(/Supporting Documents/i);
    var codes = await wb.sheet(/^Codes$/i), cm = await wb.sheet(/^CM$/i), mrc = await wb.sheet(/^MRC/i), fn = await wb.sheet(/^FN LIST$/i);
    var at = {}, missing = [];
    function need(k, where) { if (where) at[k] = where; else missing.push(k); }
    function head(k, re, n) { need(k, under(T, label(T, re))[n || 0]); }
    [['province', /^Province$/], ['applicant', /^Applicant Name$/], ['streetNo', /^Street Number$/], ['streetName', /^Street Name$/], ['poBox', /^PO Box$/], ['city', /^City\/Municipality$/], ['mailProv', /^Province \/ Territory$/], ['postal', /postal code$/i],
      ['contact', /^Contact Person$/], ['position', /^Position$/], ['phone', /^Telephone$/], ['phoneExt', /^Extension$/], ['cell', /^Cellular$/], ['email', /^E-Mail Address$/], ['name', /^Project Name$/], ['contract', /^Contract Process Type$/], ['managed', /^How will construction/], ['homes', /^No\. of Units$/],
      ['completion', /^Expected Project Completion/], ['comments', /COMMENTS$/], ['signer', /^Authorized Applicant/], ['signed', /^Date$/]].forEach(function (x) { head(x[0], x[1]); });
    [['app', /^Expected Final Application$/], ['start', /^Expected Project Start$/]].forEach(function (x) { head(x[0] + 'Day', x[1]); head(x[0] + 'Month', x[1], 1); head(x[0] + 'Year', x[1], 2); });
    if (at.name) need('contractOther', name(T.list.filter(function (x) { return x.r > ref(at.name).r && x.r < ref(at.name).r + 8 && isInput(T, x); })[0]));
    // CMHC locks the signer's position but still asks for it, so it is found by its heading.
    var sign = at.signer && ref(at.signer).r, pos = labels(T, function (v) { return v === 'Position'; }).filter(function (x) { return x.r === sign - 1; })[0];
    if (pos && cellAt(T, pos.c, sign)) at.signerRole = colName(pos.c) + sign;
    function beside(k, re, n) { need(k, right(T, label(T, re))[n || 0]); }
    beside('initial', /^Input Initial Allocated/); beside('revised', /^Input Revised Allocated/); beside('lender', /^Choice of Lender/); beside('years', /^Amortization Period/); beside('months', /^Amortization Period/, 1);
    beside('advances', /requesting progress advances/); beside('otherRev', /Other Revenue \(Total Monthly/i); beside('otherWhat', /Other \(specify\) \(Total Monthly/i); beside('otherAmount', /Other \(specify\) \(Total Monthly/i, 1);
    if (at.lender) {
      var ln = ref(at.lender), next = T.list.filter(function (x) { return x.r > ln.r && x.r < ref(at.years || 'A1').r && isInput(T, x); });
      need('lenderName', name(next[0])); need('lenderRate', name(next[1]));
    }
    // Costs: the first input in the row is per home, the second is the project total.
    function costs(list, column, after, before) {
      list.forEach(function (x) {
        var want = x[1].toLowerCase(), lab = labels(T, function (v) { return bare(v).indexOf(want) === 0; }).filter(function (l) { return l.r > after && l.r < before; })[0];
        need(x[0], right(T, lab)[column]);
      });
    }
    function rowOf(re) { var l = label(T, re); if (!l) missing.push(String(re)); return l ? l.r : 0; }
    var r1 = rowOf(/CONSTRUCTION COSTS$/), r9 = rowOf(/Building and Landscaping Costs \(Subtotal/), r16 = rowOf(/Site Servicing \(Subtotal/), r23 = rowOf(/Other \(Subtotal/), rf = rowOf(/PROPOSED FINANCING$/), rl = rowOf(/LOAN DETAILS$/), ro = rowOf(/Annual Operating Expenses \(for/i), rs = rowOf(/Calculation of Section 95 Subsidy$/);
    costs(FEES, 1, r1, r9); costs(BUILDING, 1, r9, r16); costs(SERVICING, 1, r16, r23); costs(OTHER_COST, 1, r23, rf); costs(EQUITY, 1, rf, rl); costs(OPERATING, 0, ro, rs);
    // Unit make-up table
    var cols = [/^NEW OR EXISTING/, /^UNIT TYPE$/, /^NO\. OF UNITS OR BEDS/, /^INPUT APPLICANT AMOUNT/].map(function (re) { return label(T, re); });
    var mix = []; if (cols.every(Boolean)) for (var r = cols[0].r + 1; r < cols[0].r + 30; r++) {
      var row = cols.map(function (c) { var x = cellAt(T, c.c, r); return isInput(T, x) ? name(x) : ''; });
      if (row.every(Boolean)) mix.push(row); else if (mix.length) break;
    }
    if (!mix.length) missing.push('unit make-up');

    // Planning details: the first home's column, then the same rows for each other home.
    var one = label(P, /^Unit 1$/), plan = {}, homes = 0, lastRow = Math.max.apply(null, P.list.map(function (x) { return x.r; }));
    if (one) while (homes < MAX_HOMES && clean((cellAt(P, one.c + homes, one.r) || {}).v) === 'Unit ' + (homes + 1)) homes++;
    var heads = P.list.filter(function (x) { return x.c === 2 && typeof x.v === 'string' && x.v && one && x.r > one.r; }).sort(function (a, b) { return a.r - b.r; });
    function rows(re) {
      var i = heads.findIndex(function (h) { return re.test(clean(h.v)); }); if (i < 0) return [];
      var end = heads[i + 1] ? heads[i + 1].r : lastRow + 1;
      return P.list.filter(function (x) { return x.c === one.c && x.r >= heads[i].r && x.r < end && isInput(P, x); }).map(function (x) { return x.r; });
    }
    PLAN.forEach(function (p) {
      var rr = rows(p[0]);
      // Square footage has a second box for square metres, which stays empty.
      p[1].forEach(function (f, i) { if (rr[i]) plan[f[0]] = rr[i]; else missing.push(f[0]); });
    });
    var esa = rows(ESA_COST)[0];
    if (missing.length) {
      console.warn('[funding] Section 95 form, not found:', missing);
      throw problem('This version of CMHC’s form is laid out differently, so the app can’t fill it in yet. Check that it’s the blank Section 95 Budget Take-Up Form, then ask your administrator.');
    }

    // Supporting documents: every Yes/No box between one document's heading and the next.
    var docs = {}, marks = labels(D, function (v) { return DOC_ENDS.test(v); }).map(function (x) { return x.r; });
    DOCS.forEach(function (d) {
      var l = labels(D, function (v) { return d[1].test(v) && !/^(Description|LIST OF|Click|Note)/i.test(v); })[0];
      docs[d[0]] = l ? l.r : 0; if (l) marks.push(l.r);
    });
    Object.keys(docs).forEach(function (k) {
      var from = docs[k]; if (!from) { docs[k] = []; return; }
      var to = marks.filter(function (m) { return m > from; }).sort(function (a, b) { return a - b; })[0] || from + 20;
      docs[k] = D.list.filter(function (x) { return x.r >= from && x.r < to && isInput(D, x) && D.checks.some(function (c) { return /Yes,No/.test(c.from) && c.where.some(function (w) { return within(w, x.c, x.r); }); }); }).map(name);
    });

    // First Nations, as CMHC spells them, by province.
    var nh = label(fn, /^First Nation Name$/), ph = labels(fn, function (v) { return /^Province/.test(v); }).filter(function (x) { return nh && x.r === nh.r; })[0], nations = {};
    if (nh && ph) fn.list.forEach(function (x) { if (x.c === nh.c && x.r > nh.r && x.v) { var p = clean((cellAt(fn, ph.c, x.r) || {}).v); if (p) (nations[p] = nations[p] || []).push(String(x.v)); } });
    Object.keys(nations).forEach(function (p) { nations[p].sort(); });

    function list(S, where) {
      var x = ref(where), c = S.checks.find(function (d) { return d.where.some(function (w) { return within(w, x.c, x.r); }); }); if (!c) return [];
      if (/^"/.test(c.from)) return c.from.replace(/^"|"$/g, '').split(',').map(function (v) { return /^\d+$/.test(v) ? Number(v) : v; });
      var m = /^Codes!(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)$/.exec(c.from); if (!m) return [];
      var b = box(m[1]), out = [];
      for (var rr = b.r1; rr <= b.r2; rr++) { var v = (cellAt(codes, b.c1, rr) || {}).v; if (v !== '' && v != null) out.push(v); }
      return out;
    }
    var lists = {};
    ['contract', 'managed', 'completion', 'lender', 'years', 'months', 'appDay', 'appMonth', 'appYear', 'startYear'].forEach(function (k) { lists[k] = list(T, at[k]); });
    PLAN.forEach(function (p) { p[1].forEach(function (f) { if (f[2][0] === 'l') lists[f[0]] = list(P, colName(one.c) + plan[f[0]]); }); });

    // Minimum monthly rent per bedroom size, by province.
    var rents = {}, rh = label(mrc, /^1 Bedroom$/);
    if (rh) mrc.list.filter(function (x) { return x.c < rh.c && x.r > rh.r && nations[clean(x.v)]; }).forEach(function (p) {
      var key = clean(p.v); if (rents[key]) return; rents[key] = {};
      for (var c = rh.c; c < rh.c + 8; c++) { var t = clean((cellAt(mrc, c, rh.r) || {}).v), v = (cellAt(mrc, c, p.r) || {}).v; if (/Bedroom$/.test(t) && typeof v === 'number') rents[key][t] = v; }
    });
    // Interest rates by completion year, and CMHC's allowance for cancelled homes.
    var lend = label(cm, /^Lending Rates$/), adj = label(cm, /^% variance - number of units$/), rates = [];
    if (lend) [0, 2, 3, 4, 5].forEach(function (n) { var v = (cellAt(cm, 3, lend.r + n) || {}).v; if (typeof v === 'number' && v > 0 && v < 1) rates.push(v); });
    var year = Number((label(T, /^20\d\d - 20\d\d$/) || { v: '' }).v.slice(0, 4));
    var adjust = adj && (cellAt(cm, 3, adj.r) || {}).v;
    var listsOk = Object.keys(lists).every(function (k) { return lists[k].length; });
    if (!year || rates.length !== 5 || typeof adjust !== 'number' || !Object.keys(rents).length || !Object.keys(nations).length || !listsOk) {
      console.warn('[funding] Section 95 form tables:', { year: year, rates: rates, adjust: adjust, rents: rents, lists: lists });
      throw problem('The rates and lists in this form couldn’t be read. Ask CMHC for a new blank copy, and don’t open and save it before adding it here.');
    }
    var used = ['applicant', 'name', 'homes', 'initial'].some(function (k) { return T.cells[at[k]].v !== ''; });
    return { blob: blob, year: year, at: at, mix: mix, docs: docs, plan: plan, esa: esa, first: one.c, homes: homes, lists: lists, nations: nations, rents: rents, rates: rates, adjust: adjust, used: used, files: { T: T.file, P: P.file, D: D.file } };
  }

  // ---- records ---------------------------------------------------------------
  function units() { return (typeof housingUnits !== 'undefined' && housingUnits) || []; }
  function blank() { return { v: 1, form: null, projectId: '', filled: false, f: { src: {} }, costs: { src: {} }, rents: {}, docs: {}, homes: [] }; }
  function open(app, ctx) {
    var saved = app.data && app.data.s95;
    var F = { data: Object.assign(blank(), saved ? JSON.parse(JSON.stringify(saved)) : {}), ctx: ctx, form: null, formNote: '', loading: true, projects: [], lots: [], picking: false, busy: false, openHomes: {} };
    return F;
  }
  // The newest form: the built-in one, or one staff added to any application.
  function knownForm(F) {
    return F.ctx.others().map(function (a) { return a.data && a.data.s95 && a.data.s95.form; }).filter(Boolean).concat(BUILT_IN)
      .sort(function (a, b) { return b.year - a.year || (a.at < b.at ? 1 : -1); })[0];
  }
  function closed(F, year) { return F.ctx.today() > (year + 1) + '-03-31'; }
  async function load(F) {
    var now = F.data.form, best = knownForm(F);
    // A draft on a closed form can't be approved, so it moves to the newer one.
    if (!now || (F.ctx.edit && closed(F, now.year) && best.year > now.year)) F.data.form = best;
    await Promise.all([loadForm(F), (async function () {
      try {
        F.projects = await F.ctx.rest('housing_projects?select=id,project_number,name,type,status,start_date,target_date,data&archived=eq.false&order=created_at.desc&limit=200') || [];
        F.lots = await F.ctx.rest('housing_project_lots?select=id,project_id,lot_number,address,legal_description,unit_id&limit=2000') || [];
      } catch (e) { console.warn('[funding] capital projects:', e); F.projectsNote = 'Capital Projects couldn’t be loaded. You can still fill in the application here.'; }
    }())]);
    F.loading = false;
  }
  async function loadForm(F) {
    try {
      var r = await fetch(F.data.form.builtIn ? F.data.form.path : await window.sbGetSignedUrl(F.data.form.path)); if (!r.ok) throw new Error('HTTP ' + r.status);
      F.form = await readForm(await r.blob()); F.formNote = '';
      prefill(F);
    } catch (e) { console.warn('[funding] Section 95 form:', e); F.form = null; F.formNote = e.say || 'CMHC’s form couldn’t be opened. Check your connection and open the application again.'; }
  }
  async function addForm(F, file) {
    if (F.busy) return;
    F.busy = true; F.ctx.rerender();
    try {
      if (!/\.xlsx$/i.test(file.name) || file.size > MAX_FILE) throw problem('Choose CMHC’s Excel form (.xlsx).');
      var form = await readForm(file);
      if (form.used) throw problem('This copy of the form is already filled in. Add CMHC’s blank form so answers from another project aren’t carried over.');
      var path = 'funding/forms/section-95/' + form.year + '-' + Date.now() + '.xlsx';
      await window.sbUploadFile(path, file);
      F.form = form; F.formNote = '';
      F.data.form = { path: path, name: file.name, year: form.year, by: F.ctx.me(), on: F.ctx.today(), at: new Date().toISOString() };
      prefill(F); F.ctx.dirty();
      F.ctx.audit('funding_form_added', 'Section 95 form for ' + years(form.year));
      F.ctx.toast('CMHC’s ' + years(form.year) + ' form added.');
    } catch (e) {
      console.warn('[funding] add form:', e);
      F.ctx.toast(e.say || 'The form couldn’t be added. Check your connection and try again.', 'error');
    }
    F.busy = false; F.ctx.rerender();
  }
  function years(y) { return y + '–' + (y + 1); }

  // Fill only what is blank, and say where it came from.
  function fill(o, k, v, src) { if (v === '' || v == null || o[k]) return; o[k] = String(v); o.src[k] = src || 'app'; }
  function prefill(F) {
    if (F.data.filled || !F.ctx.edit) return;
    F.data.filled = true;
    var f = F.data.f, p = F.ctx.profileValue, region = F.ctx.region, legal = p('legalName').toLowerCase().replace(/[^a-z0-9]/g, '');
    if (F.form.nations[region]) {
      fill(f, 'province', region); fill(f, 'mailProv', region);
      fill(f, 'applicant', F.form.nations[region].find(function (n) { return n.toLowerCase().replace(/[^a-z0-9]/g, '') === legal; }));
    }
    var m = mailing(p('mailingAddress'));
    Object.keys(m).forEach(function (k) { fill(f, k, m[k], 'check'); });
    fill(f, 'contact', p('contactName')); fill(f, 'position', p('contactTitle')); fill(f, 'phone', p('contactPhone')); fill(f, 'email', p('contactEmail'));
    fill(f, 'signer', p('signer1Name')); fill(f, 'signerRole', p('signer1Title'));
  }
  // "P.O. Box 12, Town, ON A0A 0A0" or "5 Main Road, Town, ON A0A 0A0"
  function mailing(text) {
    var out = {}, t = String(text || ''), pc = /\b([A-Z]\d[A-Z])[ -]?(\d[A-Z]\d)\b/i.exec(t);
    if (pc) { out.postal = (pc[1] + ' ' + pc[2]).toUpperCase(); t = t.replace(pc[0], ''); }
    t.split(',').map(clean).filter(Boolean).forEach(function (part) {
      var po = /^P\.?\s*O\.?\s*Box\s+(\S+)$/i.exec(part), st = /^(\d+[A-Za-z]?)\s+(.+)$/.exec(part);
      if (po) out.poBox = po[1];
      else if (st) { out.streetNo = st[1]; out.streetName = st[2]; }
      else if (!/^([A-Z]{2}|Canada)$/.test(part) && !out.city && !/^(Alberta|British Columbia|Manitoba|New Brunswick|Newfoundland.*|Nova Scotia|Nunavut|Ontario|Prince Edward Island|Quebec|Saskatchewan|Yukon|Northwest.*)$/i.test(part)) out.city = part;
    });
    return out;
  }
  function listPick(F, k, re) { var v = F.form.lists[k].find(function (x) { return re.test(String(x)); }); return v == null ? '' : String(v); }
  function newHome(id) { return { unitId: id, src: {} }; }
  function homeFrom(F, u, lot, isNew) {
    var h = newHome(u ? u.id : (lot ? 'lot:' + lot.id : 'new:' + Date.now() + '-' + F.data.homes.length)), beds = u && parseInt(u.bedrooms, 10);
    var lotNo = (lot && lot.lot_number) || (u && u.lotNumber) || '';
    var place = [u ? [u.num, u.street].filter(Boolean).join(' ') : (lot && lot.address) || '', lotNo && (/lot/i.test(lotNo) ? lotNo : 'Lot ' + lotNo)].filter(Boolean).join(', ');
    fill(h, 'address', place); fill(h, 'land', lot && lot.legal_description);
    if (u) {
      fill(h, 'lat', u.latitude); fill(h, 'lng', u.longitude); fill(h, 'sqft', u.squareFeet);
      if (beds) fill(h, 'utype', listPick(F, 'utype', beds > 5 ? /^6\+/ : new RegExp('^' + beds + ' Bedroom')));
      fill(h, 'btype', listPick(F, 'btype', { 'detached unit': /^Single Family/, 'duplex unit': /^Duplex/, '4-plex unit': /^Four-?plex/, 'mobile unit': /^Mobile/ }[u.type] || /^$/));
      if (/slab/i.test(u.foundation || '')) { fill(h, 'found1', listPick(F, 'found1', /^Slab/), 'check'); if (beds) fill(h, 'above', Math.min(beds, 5), 'check'); }
      if (/basement/i.test(u.foundation || '')) fill(h, 'level', listPick(F, 'level', /^Basement/), 'check');
    }
    if (isNew) fill(h, 'ptype', listPick(F, 'ptype', /^New construction/i), 'check');
    return h;
  }
  async function useProject(F, id) {
    var p = F.projects.find(function (x) { return x.id === id; }), d = F.data, added = 0, left = 0;
    d.projectId = id; F.ctx.dirty();
    if (!p) { F.ctx.rerender(); return; }
    fill(d.f, 'name', p.name); fill(d.f, 'start', p.start_date);
    var done = /^(\d{4}-\d{2})/.exec(p.target_date || '');
    if (done && months(F).some(function (m) { return m[0] === done[1]; })) fill(d.f, 'completion', done[1]);
    var lots = F.lots.filter(function (l) { return l.project_id === id; }), have = d.homes.map(function (h) { return h.unitId; }), isNew = p.type === 'house_build' || p.type === 'mixed';
    function add(u, lot) {
      var hid = u ? u.id : 'lot:' + lot.id; if (have.indexOf(hid) !== -1) return;
      if (d.homes.length >= F.form.homes) { left++; return; }
      d.homes.push(homeFrom(F, u, lot, isNew)); have.push(hid); added++;
    }
    lots.forEach(function (l) { add(units().find(function (u) { return u.id === l.unit_id; }) || null, l); });
    units().forEach(function (u) { if (u.projectId === id && NOT_HOMES.indexOf(u.type) === -1) add(u, null); });
    var isc = ((p.data && p.data.grants) || []).reduce(function (t, g) { return t + (/\bISC\b|Indigenous Services/i.test(g.source || '') ? num(g.amount) : 0); }, 0);
    if (isc) fill(d.costs, 'isc', isc, 'check');
    try {
      var bids = await F.ctx.rest('housing_rfq?select=award_amount&status=eq.awarded&data->>capital_project_id=eq.' + encodeURIComponent(id)) || [];
      var total = bids.reduce(function (t, b) { return t + num(b.award_amount); }, 0);
      if (total) fill(d.costs, 'building', Math.round(total), 'check');
    } catch (e) { console.warn('[funding] project RFQs:', e); }
    F.ctx.rerender();
    F.ctx.toast('Filled in from ' + p.name + '. ' + (added ? K.plural(added, 'home') + ' added.' : 'No new homes to add.') + (left ? ' ' + left + ' didn’t fit on CMHC’s form.' : ''));
  }

  // ---- CMHC's calculation, previewed -----------------------------------------
  // Same steps as the workbook's hidden "CM" sheet. Checked against finished forms.
  function months(F) {
    return F.form.lists.completion.map(function (s) { var d = new Date(Math.round((s - 25569) * 86400000)), iso = d.toISOString().slice(0, 7); return [iso, d.toLocaleDateString('en-CA', { month: 'long', year: 'numeric', timeZone: 'UTC' }), s]; });
  }
  function mix(F) {   // homes grouped the way the form wants them
    var out = [];
    F.data.homes.forEach(function (h) {
      if (!h.utype || !h.ptype) return;
      var ne = /^New construction/i.test(h.ptype) ? 'N' : 'E', g = out.find(function (x) { return x.ne === ne && x.type === h.utype; });
      if (g) g.n++; else out.push({ ne: ne, type: h.utype, n: 1 });
    });
    return out.sort(function (a, b) { return a.type < b.type ? -1 : a.type > b.type ? 1 : 0; });
  }
  function minRent(F, type) { return (F.form.rents[F.data.f.province] || {})[type] || 0; }
  function rent(F, type) { return num(F.data.rents[type]) || minRent(F, type); }
  function sum(F, list) { return list.reduce(function (t, x) { return t + Math.round(num(F.data.costs[x[0]])); }, 0); }
  function calc(F) {
    var d = F.data, c = d.costs, n = d.homes.length, o = { n: n };
    if (!F.form) return o;
    o.fees = sum(F, FEES); o.work = sum(F, BUILDING) + sum(F, SERVICING);
    o.capital = o.fees + o.work + sum(F, OTHER_COST.slice(0, 2)) - Math.round(num(c.revenuePrior));
    o.equity = sum(F, EQUITY); o.loan = o.capital - o.equity;
    o.contingency = o.work ? num(c.contingency) / o.work * 100 : (num(c.contingency) ? 100 : 0);
    var ops = OPERATING.slice(0, -1).reduce(function (t, x) { return t + Math.round(num(c[x[0]])); }, 0);
    o.opContingency = ops ? num(c.opContingency) / ops * 100 : (num(c.opContingency) ? 100 : 0);
    o.operating = ops + Math.round(num(c.opContingency));   // per home, per year
    var groups = mix(F), counted = groups.reduce(function (t, g) { return t + g.n; }, 0);
    o.revenue = n ? Math.round((groups.reduce(function (t, g) { return t + g.n * rent(F, g.type); }, 0) + num(d.f.otherRev) + num(d.f.otherAmount)) * 12 / n) : 0;
    var i = months(F).findIndex(function (m) { return m[0] === d.f.completion; });
    if (i !== -1) o.cmhcRate = F.form.rates[i < 9 ? 0 : i < 21 ? 1 : i < 33 ? 2 : i < 45 ? 3 : 4];
    o.rate = o.cmhcRate;
    var ext = num(d.f.lenderRate) / 100;
    if (external(F) && ext && o.cmhcRate && ext <= o.cmhcRate) o.rate = ext;
    var y = num(d.f.years);
    if (!n || counted !== n || !o.rate || !y || o.loan <= 0 || !o.operating) return o;
    var perHome = Math.round(o.loan / n), month = Math.pow(1 + o.rate / 2, 1 / 6) - 1, factor = month / (1 - Math.pow(1 + month, -y * 12)) * 12;
    o.payment = perHome * factor;
    o.subsidy = o.payment + o.operating - o.revenue;
    o.lifetime = n * y * o.subsidy * (1 + F.form.adjust);
    o.allocated = num(d.f.revised) || num(d.f.initial);
    if (o.allocated) o.variance = o.lifetime - o.allocated;
    // CMHC's own estimate of interest while building
    var s = /^(\d{4})-(\d{2})/.exec(d.f.start || ''), e = /^(\d{4})-(\d{2})/.exec(d.f.completion || '');
    if (s && e) {
      var len = (e[1] - s[1]) * 12 + (e[2] - s[2]), base = o.loan - Math.round(num(c.interest)), build = 0;
      if (Number((d.f.start || '').slice(8, 10)) > 1) len--;   // whole months only
      for (var t = 0; t < 3; t++) build = Math.round(len / 2 * ((base + build) * o.cmhcRate / 12));
      if (len > 0) o.advances = Math.floor(build / 100) * 100;
    }
    return o;
  }
  function external(F) { return /^External/i.test(F.data.f.lender || ''); }
  function amount(F) { var c = calc(F); return c.lifetime > 0 ? Math.round(c.lifetime) : (F.form ? 0 : F.ctx.app.amount_requested || 0); }

  // ---- what still needs attention ---------------------------------------------
  var REQUIRED = [['province', 'the province'], ['applicant', 'the applicant name as CMHC lists it'], ['city', 'the city or community'], ['mailProv', 'the mailing province'], ['postal', 'the postal code'], ['contact', 'the contact person'], ['position', 'the contact’s position'], ['phone', 'a phone number'], ['email', 'an email address'],
    ['name', 'the project name'], ['contract', 'the contract process'], ['managed', 'how the contract will be managed'], ['appDate', 'the expected application date'], ['start', 'the expected start date'], ['completion', 'the expected completion month'], ['signer', 'who will sign'], ['signerRole', 'the signer’s position']];
  function review(F) {
    var stop = [], warn = [], d = F.data, f = d.f, c = calc(F);
    function go(tab, path) { return { tab: tab, sel: '[data-rr="' + path + '"]' }; }
    function say(list, group, text, tab, path) { list.push([group, [[text, go(tab, path)]]]); }
    if (!F.form) { stop.push(['CMHC’s form', [['CMHC’s form couldn’t be opened. Try again, or add a blank copy', { tab: 'project', sel: '#s95_file' }]]]); return { stop: stop, warn: warn }; }
    var year = F.form.year, first = year + '-04-01', last = (year + 1) + '-03-31';
    if (closed(F, year)) stop.push(['CMHC’s form', [['This is the ' + years(year) + ' form, which closed on March 31, ' + (year + 1) + '. Ask CMHC for the current form and add it', { tab: 'project', sel: '#s95_file' }]]]);
    REQUIRED.forEach(function (r) { if (!clean(f[r[0]])) say(stop, 'Project', 'Enter ' + r[1], 'project', 'f.' + r[0]); });
    if (!f.poBox && !f.streetName) say(stop, 'Project', 'Enter a PO box or a street address', 'project', 'f.poBox');
    if (/^Other/i.test(f.contract || '') && !f.contractOther) say(stop, 'Project', 'Describe the contract process', 'project', 'f.contractOther');
    if (f.appDate && (f.appDate < first || f.appDate > last)) say(stop, 'Project', 'The application date must be between April 1, ' + year + ' and March 31, ' + (year + 1), 'project', 'f.appDate');
    if (f.start && f.completion && f.completion < f.start.slice(0, 7)) say(stop, 'Project', 'Completion is before the project starts', 'project', 'f.completion');
    var sy = f.start && Number(f.start.slice(0, 4)), span = F.form.lists.startYear;
    if (sy && (sy < span[0] || sy > span[span.length - 1])) say(stop, 'Project', 'CMHC’s form takes start years ' + span[0] + ' to ' + span[span.length - 1], 'project', 'f.start');
    if (!f.signed) say(warn, 'Project', 'The declaration date is blank. Add it here, or in the spreadsheet on the day it’s submitted', 'project', 'f.signed');

    if (!d.homes.length) stop.push(['Homes', [['Add the homes in this project', { tab: 'homes', sel: '[data-do="home-new"]' }]]]);
    if (d.homes.length > F.form.homes) stop.push(['Homes', ['CMHC’s form holds ' + F.form.homes + ' homes. Split the rest into another application.']]);
    d.homes.forEach(function (h, i) {
      var g = homeName(h, i), p = 'homes.' + i + '.', miss = [];
      if (!h.address && !h.land && !(h.lat && h.lng)) say(stop, g, 'Enter the street or lot, a land identifier, or the GPS location', 'homes', p + 'address');
      PLAN.forEach(function (x) { x[1].forEach(function (y) { if (y[2][1] === '*' && !h[y[0]]) miss.push(y); }); });
      if (miss.length) say(stop, g, miss.length > 3 ? miss.length + ' answers still needed, starting with ' + lower(miss[0][1]) : 'Enter ' + miss.map(function (y) { return lower(y[1]); }).join(', '), 'homes', p + miss[0][0]);
      if (/^([3-5]|6\+) Bedroom/.test(h.utype || '') && !h.baths) say(stop, g, 'Enter the number of four-piece bathrooms', 'homes', p + 'baths');
      if (h.sqft && num(h.sqft) < 100) say(warn, g, 'Check the size: ' + h.sqft + ' square feet', 'homes', p + 'sqft');
      var beds = parseInt(h.utype, 10); if (beds && h.above && num(h.above) > beds) say(stop, g, 'More bedrooms above ground than the home has', 'homes', p + 'above');
      [['sipArea', 'sipCost', 'insulated panel'], ['icfArea', 'icfCost', 'insulated concrete'], ['piles', 'pileCost', 'screw pile']].forEach(function (x) { if (!h[x[0]] !== !h[x[1]]) say(warn, g, 'Enter both the amount and the cost for ' + x[2] + ' work', 'homes', p + (h[x[0]] ? x[1] : x[0])); });
      if (!h.checked) say(stop, g, 'Tick “I’ve checked this home”', 'homes', p + 'checked');
    });

    if (!num(f.initial)) say(stop, 'Costs', 'Enter the lifetime subsidy from CMHC’s allocation letter', 'costs', 'f.initial');
    if (!num(d.costs.building) && !num(d.costs.rehab)) say(stop, 'Costs', 'Enter the building or rehabilitation cost', 'costs', 'costs.building');
    if (c.contingency > 10.0001) say(stop, 'Costs', 'Contingency is ' + c.contingency.toFixed(1) + '% of the building and servicing costs. CMHC’s limit is 10%', 'costs', 'costs.contingency');
    if (d.homes.length && c.capital > 0 && c.loan <= 0) say(stop, 'Costs', 'The Nation’s own funds cover the whole cost, so there’s no loan to subsidize', 'costs', 'costs.cash');
    if (!f.lender) say(stop, 'Costs', 'Choose a lender', 'costs', 'f.lender');
    if (external(F) && !f.lenderName) say(stop, 'Costs', 'Enter the lender’s name', 'costs', 'f.lenderName');
    if (external(F) && !(num(f.lenderRate) > 0 && num(f.lenderRate) < 25)) say(stop, 'Costs', 'Enter the lender’s interest rate', 'costs', 'f.lenderRate');
    if (!f.years) say(stop, 'Costs', 'Choose the number of years for the loan', 'costs', 'f.years');
    mix(F).forEach(function (g, i, all) {
      if (all.findIndex(function (x) { return x.type === g.type; }) !== i) return;
      if (!minRent(F, g.type)) warn.push(['Costs', ['CMHC’s form has no minimum rent for a ' + g.type.toLowerCase() + ' home in this province.']]);
      if (rent(F, g.type) < minRent(F, g.type)) say(stop, 'Costs', 'Rent for a ' + g.type.toLowerCase() + ' home is below CMHC’s minimum of ' + money(minRent(F, g.type)), 'costs', 'rents.' + g.type);
    });
    if (!c.operating) say(stop, 'Costs', 'Enter the yearly operating costs for each home', 'costs', 'costs.opInsurance');
    else [['opInsurance', 'insurance'], ['opMaintenance', 'maintenance'], ['opReserve', 'replacement reserve']].forEach(function (x) { if (!num(d.costs[x[0]])) say(warn, 'Costs', 'No yearly cost entered for ' + x[1], 'costs', 'costs.' + x[0]); });
    if (c.opContingency > 5.0001) say(stop, 'Costs', 'Operating contingency is ' + c.opContingency.toFixed(1) + '% of the other operating costs. CMHC’s limit is 5%', 'costs', 'costs.opContingency');
    if (num(f.otherAmount) && !f.otherWhat) say(stop, 'Costs', 'Say what the other monthly revenue is', 'costs', 'f.otherWhat');
    if (!f.advances) say(stop, 'Costs', 'Say whether you’ll ask for progress advances', 'costs', 'f.advances');
    if (f.advances === 'Yes' && !num(d.costs.interest)) say(warn, 'Costs', 'Progress advances usually mean interest while building' + (c.advances ? '. CMHC’s estimate is about ' + money(c.advances) : ''), 'costs', 'costs.interest');
    if (c.variance > 1) say(stop, 'Costs', 'The project needs ' + money(Math.round(c.variance)) + ' more than CMHC’s allocation. Add Nation funds or lower the costs', 'costs', 'costs.cash');
    if (c.variance < -1) say(warn, 'Costs', money(Math.round(-c.variance)) + ' of CMHC’s allocation isn’t used', 'costs', 'f.initial');

    DOCS.forEach(function (x) {
      if (!x[2]) return;
      var a = d.docs[x[0]], must = needed(F, x);
      if (must ? a !== 'Yes' : !a) say(stop, 'Documents', (must ? 'CMHC needs this: ' : 'Answer: ') + x[2], 'docs', 'docs.' + x[0]);
      if (!must && a === 'No') say(warn, 'Documents', 'Marked as not ready: ' + x[2], 'docs', 'docs.' + x[0]);
      if (a && !F.form.docs[x[0]].length) warn.push(['Documents', ['CMHC’s form has no box for this, so it isn’t filled in: ' + x[2]]]);
    });
    if (d.homes.length >= 7 && d.docs.esa === 'NA') say(warn, 'Documents', 'There are ' + d.homes.length + ' homes. Check whether 7 or more are connected, which needs a site assessment', 'docs', 'docs.esa');
    return { stop: stop, warn: warn };
  }
  function needed(F, x) { return x[3] === 'always' || (!!x[3] && F.data.homes.some(function (h) { return (h.ptype || '').indexOf(x[3]) !== -1; })); }
  function lower(s) { return s.charAt(0).toLowerCase() + s.slice(1); }
  function homeName(h, i) { return 'Home ' + (i + 1) + (h.address ? ': ' + h.address : ''); }

  // ---- rendering ---------------------------------------------------------------
  function section(title, html) { return '<div class="tic-section"><div class="tic-section-h">' + esc(title) + '</div>' + html + '</div>'; }
  function grid(html) { return '<div class="tic-grid-2">' + html + '</div>'; }
  function choose(F, text, path, opts, o) {   // a select whose values and wording differ
    var html = K.select(F, text, path, opts.map(function (x) { return x[0]; }), o);
    opts.forEach(function (x) { html = html.replace('>' + esc(x[0]) + '</option>', '>' + esc(x[1]) + '</option>'); });
    return html;
  }
  function strings(list) { return list.map(String); }
  function formHtml(F) {
    var m = F.data.form, html = '';
    if (F.busy) return '<p class="fund-note" role="status">Checking the form…</p>';
    if (F.formNote) html += '<div class="fund-warn">' + esc(F.formNote) + '</div>';
    var old = F.form && closed(F, F.form.year);
    if (F.form) html += '<p class="fund-note">Your answers fill in CMHC’s <strong>' + esc(years(F.form.year)) + '</strong> form, which you download on the Review tab.'
      + (m.builtIn ? '' : ' Added' + (m.on ? ' ' + esc(m.on) : '') + ' by ' + esc(m.by) + '.')
      + (old ? ' This form closed on March 31, ' + (F.form.year + 1) + ', so it’s for practice only. Ask CMHC for the current form and add it here.' : '') + '</p>';
    return html + (F.ctx.edit ? '<details class="fund-sec"' + (old || !F.form ? ' open' : '') + '><summary>Use a newer form from CMHC</summary><label class="tic-field"><span class="tic-field-lbl">Blank form (Excel)</span><input class="tic-input" type="file" id="s95_file" data-rr-pick="file" accept=".xlsx"/></label></details>' : '');
  }
  function projectHtml(F) {
    var file = section('CMHC’s form', formHtml(F)), html = '', f = F.data.f, L = F.form && F.form.lists;
    if (!F.form) return file;
    var pr = F.projects.map(function (p) { return [p.id, (p.project_number ? p.project_number + ' ' : '') + p.name]; });
    html += section('Capital Project', '<p class="fund-note">' + esc(F.projectsNote || (pr.length ? 'Choose the project to copy its name, dates, lots, homes, awarded bids and ISC funding. Only blanks are filled in.' : 'There are no Capital Projects yet. You can still fill in the application here.')) + '</p>'
      + (pr.length ? '<label class="tic-field"><span class="tic-field-lbl">Project</span><select class="tic-input" id="s95_project" data-rr-pick="project"' + K.dis(F) + '><option value="">None</option>' + pr.map(function (p) { return '<option value="' + esc(p[0]) + '"' + (p[0] === F.data.projectId ? ' selected' : '') + '>' + esc(p[1]) + '</option>'; }).join('') + '</select></label>'
        + (F.data.projectId && F.ctx.edit ? '<div class="fund-actions">' + K.btn('project', 'Fill blanks from the project again') + '</div>' : '') : ''));
    var provinces = Object.keys(F.form.nations).sort();
    html += section('Applicant', grid(K.select(F, 'Province', 'f.province', provinces) + K.select(F, 'Applicant, as CMHC lists it', 'f.applicant', F.form.nations[f.province] || [])
      + K.input(F, 'PO box', 'f.poBox', { optional: true, max: 20 }) + K.input(F, 'Street number', 'f.streetNo', { optional: true, max: 20 }) + K.input(F, 'Street name', 'f.streetName', { optional: true }) + K.input(F, 'City or community', 'f.city')
      + K.select(F, 'Mailing province', 'f.mailProv', provinces) + K.input(F, 'Postal code', 'f.postal', { max: 7 })));
    html += section('Contact', grid(K.input(F, 'Contact person', 'f.contact') + K.input(F, 'Position', 'f.position') + K.input(F, 'Phone', 'f.phone', { type: 'tel', max: 20 }) + K.input(F, 'Extension', 'f.phoneExt', { optional: true, max: 10 })
      + K.input(F, 'Mobile', 'f.cell', { type: 'tel', max: 20, optional: true }) + K.input(F, 'Email', 'f.email', { type: 'email' })));
    html += section('Project', grid(K.input(F, 'Project name', 'f.name', { wide: true }) + K.select(F, 'Contract process', 'f.contract', strings(L.contract)) + K.select(F, 'How the contract is managed', 'f.managed', strings(L.managed))
      + (/^Other/i.test(f.contract || '') ? K.input(F, 'Describe the contract process', 'f.contractOther', { wide: true }) : '')
      + K.input(F, 'Expected final application', 'f.appDate', { type: 'date', hint: 'April 1, ' + F.form.year + ' to March 31, ' + (F.form.year + 1) }) + K.input(F, 'Expected start', 'f.start', { type: 'date' }) + choose(F, 'Expected completion', 'f.completion', months(F), { hint: 'CMHC’s interest rate depends on this month' })
      + K.input(F, 'Comments for CMHC', 'f.comments', { wide: true, optional: true, max: 1500 })));
    return html + section('Declaration', '<p class="fund-note">The person who will sign for the Nation. The signature itself is added outside the app.</p>' + grid(K.input(F, 'Name', 'f.signer') + K.input(F, 'Position', 'f.signerRole') + K.input(F, 'Date', 'f.signed', { type: 'date', optional: true }))) + file;
  }
  function homeStatus(F, i, rv) {
    var h = F.data.homes[i], g = homeName(h, i), n = (rv || review(F)).stop.filter(function (s) { return s[0] === g; }).length;
    return [h.utype || 'Size not chosen', h.ptype, n ? K.plural(n, 'item') + ' to fix' : 'Ready'].filter(Boolean).join(' · ');
  }
  function planField(F, i, x) {
    var p = 'homes.' + i + '.' + x[0], o = { optional: x[2][1] !== '*' };
    if (x[2][0] === 'l') return K.select(F, x[1], p, strings(F.form.lists[x[0]]), o);
    if (x[2][0] === '$') return K.input(F, x[1], p, { optional: true, money: true, max: 14 });
    return K.input(F, x[1], p, Object.assign(o, { max: x[2][0] === 'n' ? 10 : 250, type: x[2][0] === 'n' ? 'number' : '' }));
  }
  function homeHtml(F, i, rv) {
    var h = F.data.homes[i], idx = ' data-h="' + i + '"', all = PLAN.reduce(function (a, p) { return a.concat(p[1]); }, []), cut = all.findIndex(function (x) { return x[0] === 'baths'; });
    function part(list) { return grid(list.map(function (x) { return planField(F, i, x); }).join('')); }
    return '<details class="fund-home" data-home="' + i + '"' + (F.openHomes[h.unitId] ? ' open' : '') + '><summary><span class="fund-home-n">' + (i + 1) + '</span><span class="fund-home-t">' + esc(h.address || 'New home')
      + '<small data-rr-status="' + i + '">' + esc(homeStatus(F, i, rv)) + '</small></span></summary><div class="fund-home-b">'
      + (F.ctx.edit ? '<div class="fund-actions">' + (F.data.homes.length > 1 ? K.btn('home-copy', 'Copy building details to the other homes', idx) : '') + K.btn('home-del', 'Remove home', idx) + '</div>' : '')
      + part(all.slice(0, cut)) + '<p class="fund-note">CMHC may raise the maximum price for these. Leave out any that don’t apply.</p>' + part(all.slice(cut))
      + '<label class="fund-need"><input type="checkbox" data-rr="homes.' + i + '.checked"' + (h.checked ? ' checked' : '') + K.dis(F) + '/><span>I’ve checked this home’s details' + (h.checkedBy ? '<small>' + esc(h.checkedBy) + '</small>' : '') + '</span></label></div></details>';
  }
  function homesHtml(F) {
    var rv = review(F), full = F.data.homes.length >= F.form.homes, have = F.data.homes.map(function (h) { return h.unitId; });
    var html = '<p class="fund-note">One entry for each home in the project. Fill in the first one, then copy its building details to the rest.</p>' + F.data.homes.map(function (h, i) { return homeHtml(F, i, rv); }).join('');
    if (!F.ctx.edit) return html;
    if (F.picking) {
      var list = units().filter(function (u) { return have.indexOf(u.id) === -1 && NOT_HOMES.indexOf(u.type) === -1; });
      return html + '<div class="fund-pick">' + (list.length ? list.map(function (u) { return '<label class="fund-need"><input type="checkbox" data-rr-pick="' + esc(u.id) + '"/><span>' + esc([u.num, u.street].filter(Boolean).join(' ') || u.id) + '<small>' + esc([u.bedrooms ? K.plural(+u.bedrooms, 'bedroom') : '', u.status].filter(Boolean).join(' · ')) + '</small></span></label>'; }).join('') : '<p class="fund-note">Every home in Inventory is already here.</p>')
        + '</div><div class="fund-actions">' + (list.length ? K.btn('pick-add', 'Add selected homes', '', 'btn-primary') : '') + K.btn('pick-close', 'Cancel') + '</div>';
    }
    return html + (full ? '<p class="fund-note">CMHC’s form holds ' + F.form.homes + ' homes.</p>' : '<div class="fund-actions">' + K.btn('home-new', 'Add a new home', '', F.data.homes.length ? '' : 'btn-primary') + K.btn('pick-open', 'Add homes from Inventory') + '</div>');
  }
  function summaryHtml(F) {
    var c = calc(F), html = '<dl class="fund-facts"><dt>Homes</dt><dd>' + c.n + '</dd><dt>Total cost</dt><dd>' + money(c.capital) + '</dd><dt>Loan</dt><dd>' + money(c.loan) + '</dd>';
    if (c.rate) html += '<dt>Interest rate used</dt><dd>' + (c.rate * 100).toFixed(2) + '%</dd>';
    if (c.lifetime == null) return html + '</dl><p class="fund-note">The subsidy appears once the completion month, homes, loan years, costs and operating costs are in.</p>';
    html += '<dt>Loan payment</dt><dd>' + money(Math.round(c.payment * c.n / 12)) + ' a month for the project</dd><dt>Yearly subsidy</dt><dd>' + money(Math.round(c.subsidy)) + ' for each home</dd><dt>Lifetime subsidy</dt><dd><strong>' + money(Math.round(c.lifetime)) + '</strong></dd>';
    if (c.variance != null) html += '<dt>Against the allocation</dt><dd>' + (Math.abs(c.variance) <= 1 ? 'On target' : money(Math.round(Math.abs(c.variance))) + (c.variance > 0 ? ' over. The project doesn’t fit the allocation' : ' not used')) + '</dd>';
    return html + '</dl><p class="fund-note">An estimate that follows CMHC’s own calculation. CMHC’s spreadsheet gives the final figure.</p>';
  }
  function moneyFields(F, list, optional, hints) {
    return grid(list.map(function (x) { return K.input(F, x[2] || x[1], 'costs.' + x[0], { money: true, max: 16, optional: optional, hint: hints && hints[x[0]], tip: TIPS[x[0]] }); }).join(''));
  }
  function costsHtml(F) {
    var types = mix(F).map(function (g) { return g.type; }).filter(function (t, i, a) { return a.indexOf(t) === i; }), L = F.form.lists, c = calc(F);
    return '<div class="fund-sec"><div class="tic-section-h fund-t">How it adds up' + K.tipHtml({ k: 'sum', about: 'How it adds up', tip: TIPS.sum }) + '</div><div id="s95_sum" aria-live="polite">' + summaryHtml(F) + '</div></div>'
      + section('CMHC’s allocation', '<p class="fund-note">From your allocation letter.</p>' + grid(K.input(F, 'Lifetime subsidy allocated', 'f.initial', { money: true, max: 16, tip: TIPS.initial }) + K.input(F, 'Revised amount, if CMHC changed it', 'f.revised', { money: true, max: 16, optional: true, tip: TIPS.revised })))
      + section('Fees', '<p class="fund-note">Enter construction costs for the whole project, to the nearest dollar.</p>' + moneyFields(F, FEES, true, c.advances ? { interest: 'CMHC’s estimate is about ' + money(c.advances) } : null))
      + section('Building and landscaping', moneyFields(F, BUILDING, true)) + section('Site servicing', moneyFields(F, SERVICING, true)) + section('Other costs', moneyFields(F, OTHER_COST, true, { contingency: 'Up to 10% of building and servicing' }))
      + section('The Nation’s share', moneyFields(F, EQUITY, true))
      + section('Loan', grid(K.select(F, 'Lender', 'f.lender', strings(L.lender), { tip: TIPS.lender }) + K.select(F, 'Years to repay', 'f.years', strings(L.years), { tip: TIPS.years })
        + (external(F) ? K.input(F, 'Lender’s name', 'f.lenderName', { tip: TIPS.lenderName }) + K.input(F, 'Lender’s interest rate (%)', 'f.lenderRate', { max: 6, tip: TIPS.lenderRate }) : '') + K.select(F, 'Progress advances while building?', 'f.advances', ['Yes', 'No'], { tip: TIPS.advances })))
      + section('Monthly rent for each home', types.length ? '<p class="fund-note">Leave blank to use CMHC’s minimum.</p>' + grid(types.map(function (t) { return K.input(F, t, 'rents.' + t, { money: true, max: 10, optional: true, tip: TIPS.rent, hint: 'CMHC’s minimum is ' + money(minRent(F, t)) }); }).join('')) : '<p class="fund-note">Choose the size and project type of each home first.</p>')
      + section('Other monthly revenue', grid(K.input(F, 'Laundry, parking and similar, for the project', 'f.otherRev', { money: true, max: 12, optional: true, tip: TIPS.otherRev }) + K.input(F, 'Other amount, for the project', 'f.otherAmount', { money: true, max: 12, optional: true, tip: TIPS.otherAmount }) + K.input(F, 'What the other amount is', 'f.otherWhat', { optional: true, wide: true, tip: TIPS.otherWhat })))
      + section('Yearly operating costs for each home', moneyFields(F, OPERATING, true, { opContingency: 'Up to 5% of the costs above' }));
  }
  function docsHtml(F) {
    return '<p class="fund-note">Staff attach these in CMHC’s portal. Answer Yes only when the document is ready.</p>' + grid(DOCS.filter(function (x) { return x[2]; }).map(function (x) {
      return choose(F, x[2], 'docs.' + x[0], x[3] === 'always' ? [['Yes', 'Yes'], ['No', 'No']] : [['Yes', 'Yes'], ['No', 'No'], ['NA', 'Doesn’t apply']], { wide: true, hint: needed(F, x) ? 'CMHC needs this for this project' : '' });
    }).join('') + (F.form.esa ? K.input(F, 'Cost of the environmental site assessment', 'f.esaCost', { money: true, max: 14, optional: true }) : ''));
  }
  function reviewHtml(F) {
    if (K.sent(F)) return (F.form ? summaryHtml(F) : '') + section('Submitted', K.AGAIN + K.btn('xlsx', 'Section 95 form (Excel)', F.form ? '' : ' disabled'));
    var rv = review(F), a = F.ctx.app, html = (F.form ? summaryHtml(F) : '') + K.issuesHtml(F, rv) + K.approvalHtml(F, rv, 'Project, Homes, Costs and Documents');
    if (a.status === 'approved') html += section('Download and submit', '<p class="fund-note">Approved by ' + esc((a.data.approval && a.data.approval.by) || '') + '. Open the form in Excel and save it once, so CMHC’s own totals are worked out. Check it, add anything CMHC still shows in red, then attach it with your documents in CMHC’s portal.</p>'
      + '<div class="fund-actions">' + K.btn('xlsx', 'Section 95 form (Excel)', rv.stop.length ? ' disabled' : '', 'btn-primary') + '</div>' + (F.ctx.canManage ? '<p class="fund-note">Need a change? Editing it means approving it again.</p>' + K.btn('reopen', 'Edit application') : ''));
    else if (F.form) html += section('Check it in Excel', '<p class="fund-note">See the form as filled in so far. This copy is for checking only, not for CMHC.</p>' + K.btn('draft', 'Download a draft copy'));
    return html;
  }
  function render(F, tab) {
    if (F.loading) return '<p class="fund-note" role="status">Loading…</p>';
    if (tab === 'project') return projectHtml(F);
    if (tab === 'review') return reviewHtml(F);
    if (!F.form) return '<p class="fund-note">' + esc(F.formNote) + '</p>';
    return tab === 'homes' ? homesHtml(F) : tab === 'costs' ? costsHtml(F) : docsHtml(F);
  }
  function refresh(F) {
    if (F.loading) return;
    var m = document.getElementById('fundModal'), rv = review(F), box = document.getElementById('s95_sum'), amt = /** @type {HTMLInputElement} */ (document.getElementById('fa_amount'));
    K.refreshBadges(F);
    if (box && F.form) box.innerHTML = summaryHtml(F);
    m.querySelectorAll('[data-rr-status]').forEach(function (s) { var i = +s.getAttribute('data-rr-status'); if (F.data.homes[i]) s.textContent = homeStatus(F, i, rv); });
    m.querySelectorAll('input[data-rr$=".checked"]').forEach(function (c) { var h = K.at(F, c.getAttribute('data-rr')).o; if (h) c.checked = !!h.checked; });
    if (amt) amt.value = K.moneyInput(amount(F));
  }

  // ---- edits and buttons --------------------------------------------------------
  var REDRAW = ['f.province', 'f.contract', 'f.lender'];
  function edited(F, t) {
    var path = t.getAttribute('data-rr');
    if (t.id === 's95_file') { if (t.files[0] && F.ctx.edit) addForm(F, t.files[0]); return true; }
    if (t.id === 's95_project') { if (F.ctx.edit) useProject(F, t.value); return true; }
    if (!path) return t.hasAttribute('data-rr-pick');
    var x = K.at(F, path), home = /^homes\.(\d+)\./.exec(path), h = home && F.data.homes[+home[1]];
    if (x.k === 'checked') { x.o.checked = t.checked; x.o.checkedBy = t.checked ? F.ctx.me() + ', ' + F.ctx.today() : ''; refresh(F); return true; }
    if (t.type === 'tel' && typeof window.fmtPhone === 'function') window.fmtPhone(t);
    x.o[x.k] = t.hasAttribute('data-fund-money') ? (num(t.value) || '') : t.value;
    if (x.o.src) delete x.o.src[x.k];
    if (h) { h.checked = false; h.checkedBy = ''; }
    if (path === 'f.province' && (F.form.nations[t.value] || []).indexOf(F.data.f.applicant) === -1) F.data.f.applicant = '';
    if (REDRAW.indexOf(path) !== -1) { F.ctx.rerender(); F.ctx.focus('[data-rr="' + path + '"]'); }
    refresh(F);
    return true;
  }
  async function act(F, b) {
    var what = b.getAttribute('data-do'), i = +b.getAttribute('data-h'), homes = F.data.homes, h = homes[i];
    if (what === 'go') return K.goToField(F, b);
    if (what === 'xlsx' || what === 'draft') return download(F, what === 'draft', b);
    if (['pick-open', 'pick-close', 'pick-add', 'home-new', 'home-copy', 'home-del', 'project'].indexOf(what) === -1) { K.workflow(F, what, review); return; }
    if (!F.ctx.edit || !F.form) return;
    if (what === 'project') return useProject(F, F.data.projectId);
    if (what === 'pick-open' || what === 'pick-close') { F.picking = what === 'pick-open'; F.ctx.rerender(); return; }
    if (what === 'pick-add') {
      var ids = [].slice.call(document.querySelectorAll('#fundModal [data-rr-pick]:checked')).map(function (c) { return c.getAttribute('data-rr-pick'); });
      if (!ids.length) { F.ctx.toast('Select at least one home.', 'error'); return; }
      if (homes.length + ids.length > F.form.homes) { F.ctx.toast('CMHC’s form holds ' + F.form.homes + ' homes. Select fewer.', 'error'); return; }
      ids.forEach(function (id) { var u = units().find(function (x) { return x.id === id; }); if (u) homes.push(homeFrom(F, u, null, false)); });
      F.picking = false;
    }
    else if (what === 'home-new') { if (homes.length >= F.form.homes) return; var n = homeFrom(F, null, null, true); homes.push(n); F.openHomes[n.unitId] = true; }
    else if (what === 'home-copy') {
      if (!await showConfirm({ title: 'Copy building details?', message: 'This replaces the building details of the other ' + K.plural(homes.length - 1, 'home') + ' with this home’s. Addresses, locations, bedrooms, bathrooms and comments stay as they are.', confirmText: 'Copy details' })) return;
      homes.forEach(function (o) {
        if (o === h) return;
        PLAN.forEach(function (p) { p[1].forEach(function (x) { if (OWN.indexOf(x[0]) !== -1) return; o[x[0]] = h[x[0]] || ''; if (h.src[x[0]]) o.src[x[0]] = h.src[x[0]]; else delete o.src[x[0]]; }); });
        o.checked = false; o.checkedBy = '';
      });
    }
    else if (what === 'home-del') { if (!await showConfirm({ title: 'Remove this home?', message: 'Its answers are removed from this application. Inventory and the Capital Project don’t change.', confirmText: 'Remove', danger: true })) return; homes.splice(homes.indexOf(h), 1); }
    F.ctx.dirty(); F.ctx.rerender();
    if (what === 'home-new') F.ctx.focus('[data-rr="homes.' + (homes.length - 1) + '.address"]');
  }

  // ---- filling in CMHC's workbook --------------------------------------------------
  async function workbook(F, final) {
    var W = F.form, d = F.data, f = d.f, T = {}, P = {}, D = {}, A = W.at, JSZip = await window.loadJsZip(), zip = await JSZip.loadAsync(W.blob);
    // Excel only accepts a list answer in the form CMHC stored it (1.5, not "1.5").
    function fromList(k, v) { var m = v && W.lists[k].find(function (x) { return String(x) === String(v); }); return m == null ? v : m; }
    ['province', 'applicant', 'streetNo', 'streetName', 'poBox', 'city', 'mailProv', 'postal', 'contact', 'position', 'phone', 'phoneExt', 'cell', 'email', 'name', 'contract', 'managed', 'comments', 'signer', 'signerRole', 'lender', 'otherWhat', 'advances'].forEach(function (k) { if (A[k]) T[A[k]] = f[k]; });
    if (/^Other/i.test(f.contract || '')) T[A.contractOther] = f.contractOther;
    [['app', 'appDate'], ['start', 'start']].forEach(function (x) {
      var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(f[x[1]] || ''); if (!m) return;
      T[A[x[0] + 'Day']] = +m[3]; T[A[x[0] + 'Month']] = W.lists.appMonth[+m[2] - 1]; T[A[x[0] + 'Year']] = +m[1];
    });
    var end = months(F).find(function (m) { return m[0] === f.completion; }); if (end) T[A.completion] = end[2];
    T[A.signed] = K.serial(f.signed); T[A.homes] = d.homes.length || ''; T[A.years] = fromList('years', f.years);
    ['initial', 'revised', 'otherRev', 'otherAmount'].forEach(function (k) { T[A[k]] = num(f[k]) || ''; });
    if (external(F)) { T[A.lenderName] = f.lenderName; T[A.lenderRate] = num(f.lenderRate) / 100 || ''; }
    [FEES, BUILDING, SERVICING, OTHER_COST, EQUITY, OPERATING].forEach(function (l) { l.forEach(function (x) { T[A[x[0]]] = Math.round(num(d.costs[x[0]])) || ''; }); });
    mix(F).slice(0, W.mix.length).forEach(function (g, i) { var r = W.mix[i]; T[r[0]] = g.ne; T[r[1]] = g.type; T[r[2]] = g.n; T[r[3]] = rent(F, g.type); });
    d.homes.slice(0, W.homes).forEach(function (h, i) {
      var c = colName(W.first + i);
      PLAN.forEach(function (p) { p[1].forEach(function (x) { var v = h[x[0]], t = x[2][0]; if (v) P[c + W.plan[x[0]]] = t === 'l' ? fromList(x[0], v) : t === 't' ? v : num(v); }); });
    });
    if (W.esa && num(f.esaCost)) P[colName(W.first) + W.esa] = num(f.esaCost);
    DOCS.forEach(function (x) { var v = x[2] ? d.docs[x[0]] : (final ? 'Yes' : ''); W.docs[x[0]].forEach(function (c) { D[c] = v; }); });
    for (var pair of [[W.files.T, T], [W.files.P, P], [W.files.D, D]]) {
      var xml = await zip.file(pair[0]).async('string'), cells = pair[1];
      Object.keys(cells).forEach(function (c) { xml = K.put(xml, c, cells[c]); });
      zip.file(pair[0], xml, { createFolders: false });
    }
    var wb = await zip.file('xl/workbook.xml').async('string');
    zip.file('xl/workbook.xml', wb.replace(/<calcPr([^>]*?)\/>/, function (_, a) { return '<calcPr' + a.replace(/ fullCalcOnLoad="[^"]*"/, '') + ' fullCalcOnLoad="1"/>'; }), { createFolders: false });
    return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  }
  function download(F, draft, b) {
    if (!F.form || (!draft && !K.sent(F) && (F.ctx.app.status !== 'approved' || review(F).stop.length))) return;
    return K.saveFile(F, b, '_Section_95_Form' + (draft ? '_DRAFT' : '') + '.xlsx', function () { return workbook(F, !draft); });
  }

  window.FUNDING_FORMS['cmhc-section-95'] = { key: 's95', intro: 'Choose a Capital Project and the app fills in CMHC’s Section 95 form from your records. Staff check it, then submit it in CMHC’s portal.', amountLabel: 'Lifetime subsidy (worked out on the Costs tab)',
    grantNote: 'Section 95 pays a yearly subsidy toward the loan, not the cost of building. Enter only the money that pays for construction, which is usually the loan amount, not the lifetime subsidy.',
    tabs: [['project', 'Project'], ['homes', 'Homes'], ['costs', 'Costs'], ['docs', 'Documents'], ['review', 'Review']], open: open, load: load, render: render, refresh: refresh, edited: edited, act: act, amount: amount };
}());
