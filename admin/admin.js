/* admin.js — FN Hub super-admin panel (P1: auth gate, nations registry, admins).
 * Talks only to the CONTROL-PLANE ("fnhub-platform") Supabase project. Access is
 * gated by the super_admins allow-list (enforced by RLS on that project). The
 * auto-provisioning wizard (create Supabase project, deploy functions, etc.) is
 * a later phase; here you manage the registry, module licensing, and admins. */
(function () {
  'use strict';

  var PBASE = (window.PLATFORM_SUPABASE_URL || '').replace(/\/$/, '');
  var ANON  = window.PLATFORM_SUPABASE_ANON || '';
  var AUTH  = PBASE + '/auth/v1';
  var REST  = PBASE + '/rest/v1';
  var REDIRECT = location.origin + location.pathname;
  var LS_AT = 'fnhub_admin_at', LS_RT = 'fnhub_admin_rt';

  // Optional modules a nation can be licensed for (mirrors CLFN_MODULES keys).
  // Must mirror the optional-module keys in CLFN_MODULES._licensed
  // (shared-config.js). A key missing here cannot be licensed or un-licensed
  // from this panel: applyNationLicensing() only overrides keys PRESENT in
  // modules_licensed, so an omitted module silently keeps its default (true)
  // for every nation. Add new modules to both places.
  var MODULES = [
    ['finance','Finance'], ['match','Match'], ['contractors','Contractors'],
    ['renovations','Renovations'], ['rfq','RFQ'], ['mapping','Mapping'],
    ['inspections','Inspections'], ['ai_assistant','AI Assistant'],
    ['projects','Capital Projects'], ['email_intake','Email Intake'],
    ['sms_notifications','SMS / Text Notifications'], ['contractor_portal','Contractor Portal'],
    ['key_inventory','Key Inventory'], ['funding','Funding'],
    ['custom_module','Custom Module (starter)']
  ];
  // Default ENABLED state per optional module, mirroring CLFN_MODULES._enabled
  // in shared-config.js. A nation whose saved module_enablement omits a key
  // uses this default (the nation app merges saved over these defaults), so the
  // Enabled column must show the same to match what the nation actually sees.
  // Keep in sync with shared-config.js. Everything defaults ON except the portal.
  var MODULE_DEFAULT_ENABLED = {
    finance:true, match:true, contractors:true, renovations:true, rfq:true,
    mapping:true, inspections:true, ai_assistant:true, projects:true,
    email_intake:true, sms_notifications:true, contractor_portal:false,
    key_inventory:false, funding:false,
    custom_module:false
  };

  // Nation Pathways fee schedule for the invoice builder. EXACT prices -- do not
  // alter. Revised 2026-11-12 to match the schedule published on
  // nationpathways.com (November 2026 pricing audit). g=group, d=line
  // description, p=unit price (CAD), q=default qty; hours=qty is entered in
  // hours (unit is per-hour); custom=price is free-entry. NOTE: never edit the d
  // strings -- saved nation_billing rows re-select their line item by
  // exact-description match. There are NO discounts: the price is locked for the
  // signed term.
  //
  // Subscription is the FLAT per-home plan: a base platform fee plus a flat rate
  // per home on EVERY home -- no bands. FLAT_PLAN is the SINGLE SOURCE; the
  // Pricing calculator, the contract Schedule A ({{FEE_*}} tokens), the dynamic
  // invoice line and the recurring-invoices edge function all price from it.
  // Monthly billing = (annual / 12) x 1.10, rounded to the nearest $5. Setup is a
  // one-time base fee plus a per-home rate. KEEP FLAT_PLAN IN SYNC with the same
  // constant in supabase/functions/recurring-invoices/index.ts.
  var FLAT_PLAN = { base: 4560, perHomeMo: 2, setupBase: 1500, setupPerHome: 15, aiMo: 150, smsMo: 25 };
  function flatSubAnnual(homes){ var n = Math.max(0, Number(homes) || 0); return FLAT_PLAN.base + n * FLAT_PLAN.perHomeMo * 12; }
  function flatSubMonthly(homes){ return Math.round((flatSubAnnual(homes) / 12) * 1.10 / 5) * 5; }
  function flatSetup(homes){ var n = Math.max(0, Number(homes) || 0); return FLAT_PLAN.setupBase + n * FLAT_PLAN.setupPerHome; }
  var FEE_SCHEDULE = [];
  // Subscription + setup are home-count-driven (flat), billed via the dynamic path
  // (reported home count -> flat price) or the flat quick-add on the invoice
  // builder; the catalog carries an "enter amount" line for each so a manual
  // invoice or a dynamic fallback can still select one.
  FEE_SCHEDULE.push(
    { g: 'Subscription (flat plan: $4,560 base + $2/home/mo)', d: 'Subscription - Nation Pathways (flat plan, enter amount)', p: 0, q: 1, custom: true },
    { g: 'One-time setup (base + per-home; pay up front or spread over year 1)', d: 'One-time setup - Nation Pathways (flat, enter amount)', p: 0, q: 1, custom: true },
    // Add-ons (flat, every plan size)
    { g: 'Add-on', d: 'AI Staff Assistant (per month)', p: FLAT_PLAN.aiMo, q: 1 },
    { g: 'Add-on', d: 'Text-message notifications (per month, incl. 500 texts)', p: FLAT_PLAN.smsMo, q: 1 },
    // Additional services (hourly; written authorization required)
    { g: 'Additional services (hourly, written authorization)', d: 'Consulting / data cleanup / training / custom reports (per hour, 10-min incr.)', p: 150, q: 1, hours: true },
    { g: 'Additional services (hourly, written authorization)', d: 'Travel time (per hour, max 8 hrs/travel day)', p: 75, q: 1, hours: true },
    // Custom / at cost (free-entry amount)
    { g: 'Custom / at cost (enter amount)', d: 'Subscription — Tribal Council / special (custom per quote)', p: 0, q: 1, custom: true },
    { g: 'Custom / at cost (enter amount)', d: 'Text-message notifications — additional texts beyond 500 (per text)', p: 0.05, q: 1, custom: true },
    { g: 'Custom / at cost (enter amount)', d: 'AI tokens beyond the included 3,000,000 (per additional 1,000,000)', p: 15, q: 1, custom: true },
    { g: 'Custom / at cost (enter amount)', d: 'Travel expenses (at cost, NJC Travel Directive, no markup)', p: 0, q: 1, custom: true }
  );

  // Structured "professional services" billing (consulting + travel) for the
  // manual invoice builder. Each maps to a FEE_SCHEDULE line so the RATE always
  // comes from the contract (feePrice, by exact description -- never retyped);
  // the builder emits a composed invoice line carrying the project number,
  // description and hours/amount. Travel time carries the policy cap (max 8 hrs
  // per travel day, NJC Travel Directive). These are NOT subscription lines, so
  // they never earn reseller commission (isRecurringLine excludes non-subscription).
  // Service types are organized into GROUPS (rendered as <optgroup>s), data-driven
  // so sub-types are added by editing the tree -- no handler change. The hourly
  // consulting sub-types all bill at the one contract consulting rate (they share
  // the group's feeDesc, so feePrice stays the single source); only the work-type
  // label differs on the printed line. An item may override the group's kind/feeDesc
  // (Travel, Fixed price). `needsDesc` forces a description ("Other …", fixed price).
  var _SVC_CONSULT_FEE = 'Consulting / data cleanup / training / custom reports (per hour, 10-min incr.)';
  // Branching category tree for the time/activity picker (cascading <select>s).
  // Each node: {label, key?, kind?, feeDesc?, needsDesc?, children?}. A leaf (no
  // children) inherits kind + feeDesc from the nearest ancestor that sets them,
  // so every consulting leaf bills at the one contract rate (feePrice stays the
  // single source). Add/rename a branch by editing this tree -- it's data-driven.
  var SVC_TREE = [
    { label: 'Consulting & advisory', kind: 'hourly', feeDesc: _SVC_CONSULT_FEE, children: [
      { label: 'General consulting / advisory', key: 'consult' },
      { label: 'Project management', key: 'pm' },
      { label: 'Economic development', key: 'ecdev', children: [
        { label: 'Business / strategic plan', key: 'ecdev_plan' },
        { label: 'Grant / funding application', key: 'ecdev_grant' },
        { label: 'Feasibility study', key: 'ecdev_feas' },
        { label: 'General economic development', key: 'ecdev_gen' }
      ] },
      { label: 'Application / funding work', key: 'appwork' },
      { label: 'Grant administration / reporting', key: 'grantadmin' },
      { label: 'Data cleanup / migration', key: 'datatrain' },
      { label: 'Training / facilitation', key: 'training' },
      { label: 'Custom reports / analysis', key: 'reports' },
      { label: 'Policy / governance support', key: 'policy' },
      { label: 'Other consulting', key: 'other_consult', needsDesc: true }
    ] },
    { label: 'Travel', children: [
      { label: 'Travel time', key: 'travel_time', kind: 'travel_time', feeDesc: 'Travel time (per hour, max 8 hrs/travel day)' },
      { label: 'Mileage / kilometric', key: 'travel_km', kind: 'mileage', feeDesc: 'Travel expenses (at cost, NJC Travel Directive, no markup)' },
      { label: 'Meals (per diem)', key: 'travel_meals', kind: 'meal_per_diem', feeDesc: 'Travel expenses (at cost, NJC Travel Directive, no markup)' },
      { label: 'Travel expenses (at cost)', key: 'travel_exp', kind: 'atcost', feeDesc: 'Travel expenses (at cost, NJC Travel Directive, no markup)' }
    ] },
    { label: 'Fixed price', children: [
      { label: 'Fixed-price engagement', key: 'fixed', kind: 'fixed', needsDesc: true }
    ] }
  ];
  // Re-render the cascading selects inside `mount` from the current selection,
  // keeping the first `keep` levels (the change handler drops deeper levels when
  // a parent changes). Idempotent; wires change handlers on each <select>.
  function _svcTreeRender(mount, keep){
    if (!mount) return;
    keep = (keep == null) ? 999 : keep;
    var cur = mount.querySelectorAll('select.svc-sel'), idxs = [];
    for (var i = 0; i < cur.length && i < keep; i++){ var v = cur[i].value; if (v === '') break; idxs.push(parseInt(v, 10)); }
    var levels = [], nodes = SVC_TREE;
    for (var L = 0; ; L++){
      var chosen = (L < idxs.length) ? idxs[L] : null;
      levels.push({ nodes: nodes, chosen: chosen });
      if (chosen == null) break;
      var node = nodes[chosen];
      if (!node || !node.children || !node.children.length) break;
      nodes = node.children;
    }
    mount.innerHTML = levels.map(function(lv, L){
      var opts = '<option value="">' + (L === 0 ? '&mdash; category &mdash;' : '&mdash; select &mdash;') + '</option>'
        + lv.nodes.map(function(nd, j){ return '<option value="' + j + '"' + (lv.chosen === j ? ' selected' : '') + '>' + esc(nd.label) + '</option>'; }).join('');
      return '<select class="svc-sel" data-level="' + L + '">' + opts + '</select>';
    }).join('');
    Array.prototype.forEach.call(mount.querySelectorAll('select.svc-sel'), function(s){
      s.addEventListener('change', function(){
        _svcTreeRender(mount, parseInt(s.getAttribute('data-level'), 10) + 1);
        if (typeof window._svcTreeOnChange === 'function') window._svcTreeOnChange(mount);
      });
    });
  }
  // Resolve the current selection to a leaf, inheriting kind/feeDesc down the path.
  // Returns null if nothing is chosen or the deepest choice still has children.
  function _svcTreeResolve(mount){
    if (!mount) return null;
    var sels = mount.querySelectorAll('select.svc-sel'), idxs = [];
    for (var i = 0; i < sels.length; i++){ var v = sels[i].value; if (v === '') return null; idxs.push(parseInt(v, 10)); }
    if (!idxs.length) return null;
    var nodes = SVC_TREE, node = null, kind = null, feeDesc = null, needsDesc = false, key = null, path = [];
    for (var L = 0; L < idxs.length; L++){
      node = nodes[idxs[L]]; if (!node) return null;
      path.push(node.label);
      if (node.kind != null) kind = node.kind;
      if (node.feeDesc !== undefined) feeDesc = node.feeDesc;
      if (node.needsDesc) needsDesc = true;
      if (node.key) key = node.key;
      nodes = node.children || [];
    }
    if (node.children && node.children.length) return null;
    return { kind: kind, feeDesc: feeDesc, label: path[path.length - 1], fullLabel: path.join(' / '), needsDesc: needsDesc, key: key, path: path };
  }

  // Contract prices come from FEE_SCHEDULE (never retyped), so the subscription
  // agreement's Schedule A and the reseller pricing summary always match the
  // invoice catalog. Lookups are by exact description.
  // The Provider's hourly professional-services rate. Persisted on
  // platform_owner.hourly_rate (edited on the Pricing tab); null = not loaded /
  // not set, so the FEE_SCHEDULE default below applies. feePrice() is the single
  // source, so setting this flows to the contracts ({{FEE_HOURLY}}), travel time
  // (50% derived), the dynamic invoice line, the Time & activities log and the
  // reseller pricing summary all at once.
  var _hourlyRate = null;
  function _hourlyDefault(){ for (var i = 0; i < FEE_SCHEDULE.length; i++){ if (FEE_SCHEDULE[i].d === _SVC_CONSULT_FEE) return FEE_SCHEDULE[i].p; } return 150; }
  function _effectiveHourly(){ return (_hourlyRate != null && isFinite(_hourlyRate) && _hourlyRate > 0) ? _hourlyRate : _hourlyDefault(); }
  function feePrice(desc){
    // Hourly professional-services rate: use the saved Provider rate when set.
    if (desc === _SVC_CONSULT_FEE) return _effectiveHourly();
    // Travel time is billed at 50% of the hourly consulting rate, DERIVED so it
    // tracks the hourly rate automatically (see the contract Schedule A, s.4.2).
    if (desc === 'Travel time (per hour, max 8 hrs/travel day)'){
      return Math.round(_effectiveHourly() * 0.5 * 100) / 100;
    }
    for (var i = 0; i < FEE_SCHEDULE.length; i++){ if (FEE_SCHEDULE[i].d === desc) return FEE_SCHEDULE[i].p; }
    throw new Error('Fee schedule item missing: ' + desc);
  }
  function feeFmt(n){ n = Number(n) || 0; return '$' + (n % 1 ? n.toFixed(2) : String(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  // Clean hours display for 10-minute (1/6 hr) billing — avoids ugly repeating
  // decimals (7/6 -> "1h 10m" instead of 1.1666666667). The billed quantity
  // stays the precise fraction so hours x rate is exact.
  function _fmtHoursMin(h){
    var totalMin = Math.round((Number(h) || 0) * 60);
    var hh = Math.floor(totalMin / 60), mm = totalMin % 60;
    if (hh && mm) return hh + 'h ' + mm + 'm';
    if (hh) return hh + 'h';
    return mm + 'm';
  }
  // Minutes dropdown for the time-entry form: 10-minute increments only, matching
  // the fee schedule's "10-min incr." hourly billing. Time is entered as whole
  // hours + one of these, never a raw decimal, so staff can't key an off-grid
  // value like 1.17h.
  var _TIME_MIN_OPTIONS = [0, 10, 20, 30, 40, 50].map(function(m){
    return '<option value="' + m + '">' + ('0' + m).slice(-2) + ' min</option>';
  }).join('');

  // ---- NJC Travel Directive rate schedule -----------------------------------
  // Travel expenses on the time log are billed from the Provider's contract rate
  // schedule (shown in the consulting agreement's Schedule A): mileage = km x the
  // per-jurisdiction kilometric rate; meals = days x the daily per-diem. These
  // follow the National Joint Council (NJC) Travel Directive. The authoritative
  // copy lives in the platform table `platform_travel_rates` (one row); these are
  // STARTING DEFAULTS so the app works before that row exists or a scrape runs --
  // confirm/update them via the Travel rate schedule card (Pricing) or the Scrape
  // button. cents_per_km is in cents; meal values are dollars per day.
  var NJC_RATE_DEFAULTS = {
    kilometric: [
      { jurisdiction: 'Alberta',                   cents_per_km: 55.5 },
      { jurisdiction: 'British Columbia',          cents_per_km: 60.0 },
      { jurisdiction: 'Manitoba',                  cents_per_km: 56.0 },
      { jurisdiction: 'New Brunswick',             cents_per_km: 59.5 },
      { jurisdiction: 'Newfoundland and Labrador', cents_per_km: 61.5 },
      { jurisdiction: 'Northwest Territories',     cents_per_km: 73.5 },
      { jurisdiction: 'Nova Scotia',               cents_per_km: 60.5 },
      { jurisdiction: 'Nunavut',                   cents_per_km: 71.5 },
      { jurisdiction: 'Ontario',                   cents_per_km: 61.0 },
      { jurisdiction: 'Prince Edward Island',      cents_per_km: 58.5 },
      { jurisdiction: 'Quebec',                    cents_per_km: 61.0 },
      { jurisdiction: 'Saskatchewan',              cents_per_km: 54.5 },
      { jurisdiction: 'Yukon',                     cents_per_km: 72.5 }
    ],
    meals: { breakfast: 24.00, lunch: 24.30, dinner: 59.60, incidentals: 17.80 },
    effective_date: '',          // filled when scraped/edited
    source_url: 'https://www.njc-cnm.gc.ca/directive/d10/en'
  };
  // Live schedule, replaced at boot by the stored row when present (merged over
  // defaults). Always an object with the same shape.
  window._njcRates = window._njcRates || NJC_RATE_DEFAULTS;
  function _njcRates(){ var r = window._njcRates; return (r && typeof r === 'object') ? r : NJC_RATE_DEFAULTS; }
  function _njcKilometric(){ var k = _njcRates().kilometric; return Array.isArray(k) && k.length ? k : NJC_RATE_DEFAULTS.kilometric; }
  function _njcKmCents(jur){
    var list = _njcKilometric();
    for (var i = 0; i < list.length; i++){ if (list[i] && list[i].jurisdiction === jur){ var c = Number(list[i].cents_per_km); return isFinite(c) ? c : 0; } }
    return 0;
  }
  function _njcKmDollars(jur){ return Math.round(_njcKmCents(jur)) / 100; }     // $/km (cents -> dollars)
  function _njcMeals(){ var m = _njcRates().meals; return (m && typeof m === 'object') ? m : NJC_RATE_DEFAULTS.meals; }
  function _njcMealDaily(){ var m = _njcMeals(); return (Number(m.breakfast)||0) + (Number(m.lunch)||0) + (Number(m.dinner)||0) + (Number(m.incidentals)||0); }
  var _MEAL_KEYS = ['breakfast', 'lunch', 'dinner', 'incidentals'];
  function _mealLabel(k){ return k.charAt(0).toUpperCase() + k.slice(1); }
  // Checkbox row for choosing which meals to claim (some may be provided that day).
  // Default all claimed. data-meal-claim marks each box; _timeRecalc re-reads them.
  function _mealChoicesHtml(selected){
    var m = _njcMeals();
    var sel = selected || _MEAL_KEYS;   // default: all claimed
    return '<label style="font-size:12px;font-weight:600;color:var(--ink);">Meals claimed <span style="color:var(--muted);font-weight:500;">(uncheck any provided that day)</span></label>'
      + '<div style="display:flex;gap:16px;flex-wrap:wrap;margin-top:5px;">'
      + _MEAL_KEYS.map(function(k){
          var on = sel.indexOf(k) !== -1;
          return '<label style="display:flex;align-items:center;gap:5px;font-size:13px;color:var(--ink);"><input type="checkbox" data-meal-claim="' + k + '"' + (on ? ' checked' : '') + '> ' + _mealLabel(k) + ' <span style="color:var(--muted);">' + feeFmt(Number(m[k]) || 0) + '</span></label>';
        }).join('')
      + '</div>';
  }
  // Which meals are currently ticked in the form (falls back to all four when the
  // meal row is not mounted, e.g. before first render).
  function _mealSelectedKeys(){
    var boxes = document.querySelectorAll('[data-meal-claim]');
    if (!boxes.length) return _MEAL_KEYS.slice();
    var out = [];
    Array.prototype.forEach.call(boxes, function(b){ if (b.checked) out.push(b.getAttribute('data-meal-claim')); });
    return out;
  }
  function _mealRateFor(keys){ var m = _njcMeals(); return (keys || []).reduce(function(s, k){ return s + (Number(m[k]) || 0); }, 0); }
  // Contract Schedule A cell text for the NJC travel rates (consulting SLA).
  function _slaMileageText(){
    var eff = _njcRates().effective_date;
    var on = _njcKmCents('Ontario');
    var egc = on ? (' (e.g. Ontario ' + Math.round(on) + ' cents/km)') : '';
    return 'Per the NJC Travel Directive kilometric rate for the province/territory of travel' + egc + (eff ? ', rates in effect ' + eff : '') + ', at cost, no markup';
  }
  function _slaMealsText(){
    var m = _njcMeals();
    return feeFmt(_njcMealDaily()) + ' per day (NJC per-diem: breakfast ' + feeFmt(Number(m.breakfast)||0) + ', lunch ' + feeFmt(Number(m.lunch)||0) + ', dinner ' + feeFmt(Number(m.dinner)||0) + ', incidentals ' + feeFmt(Number(m.incidentals)||0) + ')';
  }
  function _njcJurisOptions(sel){
    return _njcKilometric().map(function(k){
      var j = k.jurisdiction || '';
      var def = (sel != null) ? (j === sel) : (j === 'Ontario');
      return '<option value="' + esc(j) + '"' + (def ? ' selected' : '') + '>' + esc(j) + ' (' + feeFmt(_njcKmDollars(j)) + '/km)</option>';
    }).join('');
  }
  // Fetch the stored schedule once per dashboard session; merge over defaults so
  // a partially-filled row still resolves every field. Fail-open (keep defaults).
  var _njcLoaded = false;
  async function _njcEnsureLoaded(){
    if (_njcLoaded) return window._njcRates;
    _njcLoaded = true;
    try {
      var r = await api('GET', '/platform_travel_rates?id=eq.current&select=*&limit=1');
      if (r.ok){
        var rows = await r.json().catch(function(){ return []; });
        var row = rows && rows[0];
        if (row){
          window._njcRates = {
            kilometric: (Array.isArray(row.kilometric) && row.kilometric.length) ? row.kilometric : NJC_RATE_DEFAULTS.kilometric,
            meals: (row.meals && typeof row.meals === 'object' && Object.keys(row.meals).length) ? row.meals : NJC_RATE_DEFAULTS.meals,
            effective_date: row.effective_date || '',
            source_url: row.source_url || NJC_RATE_DEFAULTS.source_url,
            scraped_at: row.scraped_at || null,
            updated_at: row.updated_at || null
          };
        }
      }
    } catch (e) { /* keep defaults */ }
    return window._njcRates;
  }
  window._njcEnsureLoaded = _njcEnsureLoaded;

  // (Banded helpers removed with the flat-plan switch: subscription + setup are
  // the flat per-home plan -- see FLAT_PLAN / flatSubAnnual / flatSubMonthly /
  // flatSetup above.)
  // One-paragraph summary of the published pricing (reseller agreement s.6.1 default).
  function feeScheduleSummary(){
    return "Per the Owner's published fee schedule (CAD, plus applicable taxes). Subscription is the flat per-home plan: a base platform fee of "
      + feeFmt(FLAT_PLAN.base) + '/year plus ' + feeFmt(FLAT_PLAN.perHomeMo) + ' per home per month, on every home the nation manages (billed annually in advance; or that annual total / 12 + 10%, billed monthly); Tribal Council / special deployments by quote. '
      + 'One-time setup: a base fee of ' + feeFmt(FLAT_PLAN.setupBase) + ' plus ' + feeFmt(FLAT_PLAN.setupPerHome) + ' per home, including onboarding and training; setup may be paid up front or spread across the first year\'s invoices at no extra cost. '
      + 'Add-ons: AI Staff Assistant ' + feeFmt(feePrice('AI Staff Assistant (per month)')) + '/month (every plan size; includes up to 3,000,000 AI tokens/month, then ' + feeFmt(feePrice('AI tokens beyond the included 3,000,000 (per additional 1,000,000)')) + ' per additional 1,000,000 where a higher limit is approved); text-message notifications ' + feeFmt(feePrice('Text-message notifications (per month, incl. 500 texts)')) + '/month including 500 texts, then $0.05 per additional text. '
      + 'Additional services ' + feeFmt(feePrice('Consulting / data cleanup / training / custom reports (per hour, 10-min incr.)')) + '/hour; travel time '
      + feeFmt(feePrice('Travel time (per hour, max 8 hrs/travel day)')) + '/hour; travel expenses at cost. '
      + 'Prices are locked for the signed term (no discounts). Only recurring subscription fees earn Commission (Section 7.3).';
  }

  // Provider fallback details -- brand is Nation Pathways; the owner entity is
  // Proctor Solutions. Printed on invoices only when the Owner record is blank;
  // the authoritative party details for generated contracts come from the Owner
  // record (platform_owner, Resellers tab) -- update that too.
  var PROVIDER = {
    name:  'Nation Pathways',
    addr1: '152 Simon Lake Drive, Box 392',
    addr2: 'Naughton, Ontario  P0M 2M0',
    phone: '705-960-5076',
    email: 'hello@nationpathways.com'
  };
  // Past-due interest rate per the agreement (Section 7.4): 1% per month.
  var INTEREST_MONTHLY = 0.01;
  // YYYY-MM-DD for today + n days (browser Date is available here).
  function _dPlus(n){ return new Date(Date.now() + n * 86400000).toISOString().slice(0, 10); }
  // Grouped <select> of the fee schedule (built at render time so _money exists).
  // Descriptions the structured quick-add builders (Subscription & setup,
  // Professional services) already handle -- hidden from the raw catalog picker
  // so each item lives in ONE place. (They stay in FEE_SCHEDULE for pricing and
  // the recurring-billing fallback picker, which still needs the subscription line.)
  var _FEE_IN_BUILDER = {
    'Subscription - Nation Pathways (flat plan, enter amount)': 1,
    'One-time setup - Nation Pathways (flat, enter amount)': 1,
    'Consulting / data cleanup / training / custom reports (per hour, 10-min incr.)': 1,
    'Travel time (per hour, max 8 hrs/travel day)': 1,
    'Travel expenses (at cost, NJC Travel Directive, no markup)': 1
  };
  function _feeScheduleSelectHtml(){
    var groups = [];
    FEE_SCHEDULE.forEach(function(it, i){
      if (_FEE_IN_BUILDER[it.d]) return;   // covered by a structured builder below
      var gi = null;
      for (var k = 0; k < groups.length; k++){ if (groups[k].g === it.g){ gi = groups[k]; break; } }
      if (!gi){ gi = { g: it.g, items: [] }; groups.push(gi); }
      gi.items.push({ i: i, it: it });
    });
    var opts = groups.map(function(g){
      if (!g.items.length) return '';
      return '<optgroup label="' + esc(g.g) + '">' + g.items.map(function(x){
        var price = x.it.custom ? 'enter amount' : (x.it.hours ? _money(feePrice(x.it.d)) + '/hr' : _money(x.it.p));
        return '<option value="' + x.i + '">' + esc(x.it.d) + '  —  ' + price + '</option>';
      }).join('') + '</optgroup>';
    }).join('');
    return '<select id="cn-inv-catalog">' + opts + '</select>';
  }
  // <select> of professional-service types, each showing its contract rate.

  var app = document.getElementById('app');
  var esc = function (s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]; }); };
  var _nations = [];   // last-loaded nations list (so Configure can look one up)

  // Per-nation onboarding stage (nations.onboarding_status). A project-mgmt flag,
  // DISTINCT from `status` (provisioning/active/suspended). Null -> not_started.
  var ONBOARDING_LABELS = { not_started:'Not started', in_progress:'In progress', blocked:'Blocked', ready:'Ready to launch', live:'Live', complete:'Complete' };
  var ONBOARDING_COLORS = { not_started:'#8a93a6', in_progress:'#2f6df6', blocked:'#c23b4b', ready:'#b9771a', live:'#1f9d57', complete:'#1f9d57' };
  function ONBOARDING_NORM(v){ v = String(v || '').toLowerCase(); return ONBOARDING_LABELS[v] ? v : 'not_started'; }
  function onboardingBadge(v){
    v = ONBOARDING_NORM(v);
    return '<span style="display:inline-block;font-size:10px;font-weight:700;letter-spacing:.4px;text-transform:uppercase;padding:2px 8px;border-radius:999px;color:#fff;background:' + (ONBOARDING_COLORS[v] || '#8a93a6') + ';vertical-align:middle;margin-left:6px;">' + esc(ONBOARDING_LABELS[v]) + '</span>';
  }

  // External destinations referenced by the checklist + field hints. Supabase
  // dashboard deep links use the "/project/_/..." form, which resolves to the
  // operator's last-opened project (or the picker) -- exact refs aren't known
  // until the nation's project is created.
  var LINKS = {
    supaNew:  'https://supabase.com/dashboard/new',                       // create a project
    supaApi:  'https://supabase.com/dashboard/project/_/settings/api',    // URL + keys
    supaFns:  'https://supabase.com/dashboard/project/_/settings/functions', // Edge Function secrets
    supaCli:  'https://supabase.com/docs/guides/functions/deploy',        // functions deploy docs
    cf:       'https://dash.cloudflare.com',                              // Cloudflare (DNS + Workers)
    gh:       'https://github.com/fnhub-app/fnhub-platform/actions',       // deploy workflows
    azure:    'https://portal.azure.com',                                // Entra app registrations
    resend:   'https://resend.com/domains'                               // verify domain + API keys
  };
  function extLink(href, label){ return '<a href="' + href + '" target="_blank" rel="noopener" style="color:#1d4ed8;font-weight:600;">' + label + '</a>'; }
  // Small muted "where to find it" line under a form field.
  function fieldHint(html){ return '<div class="sub" style="margin:4px 0 0;font-size:11px;line-height:1.45;">' + html + '</div>'; }

  function getAT(){ return localStorage.getItem(LS_AT) || ''; }
  function getRT(){ return localStorage.getItem(LS_RT) || ''; }
  function setSession(at, rt){ if (at) localStorage.setItem(LS_AT, at); if (rt) localStorage.setItem(LS_RT, rt); }
  function clearSession(){ localStorage.removeItem(LS_AT); localStorage.removeItem(LS_RT); }
  function jwtEmail(){ try { return (JSON.parse(atob(getAT().split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))).email || '').toLowerCase(); } catch(e){ return ''; } }

  async function refreshSession(){
    var rt = getRT(); if (!rt) return false;
    try {
      var r = await fetch(AUTH + '/token?grant_type=refresh_token', { method:'POST', headers:{ apikey:ANON, 'Content-Type':'application/json' }, body: JSON.stringify({ refresh_token: rt }) });
      if (!r.ok) return false;
      var d = await r.json(); if (d && d.access_token){ setSession(d.access_token, d.refresh_token || rt); return true; }
    } catch(e){}
    return false;
  }

  async function api(method, path, body, prefer){
    var mk = function(){ var o = { method:method, headers:{ apikey:ANON, Authorization:'Bearer '+getAT(), 'Content-Type':'application/json' } }; if (prefer) o.headers['Prefer'] = prefer; if (body) o.body = JSON.stringify(body); return o; };
    var r = await fetch(REST + path, mk());
    if (r.status === 401 && await refreshSession()) r = await fetch(REST + path, mk());
    return r;
  }

  // Authed fetch for Edge Functions (and any arbitrary URL). Unlike a raw
  // fetch, it STAMPS A FRESH token on every attempt and, on a 401 (expired
  // access token -> gateway "Invalid JWT"), refreshes the session once and
  // retries -- the same self-healing api() already gives REST. The admin tab
  // stays open past the ~1h access-token TTL, and the dashboard's REST loads
  // kept refreshing it while these raw function calls did not, so a long
  // session would hit "Invalid JWT" on Apply-migration / set-secret / etc.
  // The caller's method/body/extra headers are preserved; Authorization +
  // apikey are set here (so the retry carries the NEW token, not the stale one
  // the caller captured). Returns the Response, exactly like fetch.
  async function afetch(url, opts){
    opts = opts || {};
    var mk = function(){
      var h = Object.assign({ apikey:ANON }, opts.headers || {});
      h.Authorization = 'Bearer ' + getAT();     // always current, rebuilt per attempt
      return { method: opts.method || 'GET', headers: h, body: opts.body };
    };
    var r = await fetch(url, mk());
    if (r.status === 401 && await refreshSession()) r = await fetch(url, mk());
    return r;
  }

  // ---- Two-factor (TOTP) -- enforced at admin sign-in ------------------------
  // The magic-link sign-in establishes an AAL1 session. Super-admins run the
  // control plane over every nation, so we require a SECOND factor: a TOTP
  // authenticator code that steps the session up to AAL2 before the dashboard
  // renders. Built directly on GoTrue MFA REST (no SDK). Enrollment is enforced
  // (an admin with no factor must set one up). SAFETY: if the platform project
  // has not enabled TOTP MFA (Supabase -> Authentication -> MFA), enrollment
  // errors -- we then FAIL OPEN with a warning banner instead of locking every
  // admin out of the control plane.
  function _b64urlJson(seg){ try { return JSON.parse(atob(String(seg).replace(/-/g,'+').replace(/_/g,'/'))); } catch(e){ return {}; } }
  function aalOf(){ var t = getAT(); if (!t) return ''; var p = t.split('.'); return p[1] ? (_b64urlJson(p[1]).aal || '') : ''; }
  async function _mfaFetch(path, opts){
    opts = opts || {};
    opts.headers = Object.assign({ apikey:ANON, Authorization:'Bearer '+getAT(), 'Content-Type':'application/json' }, opts.headers || {});
    return fetch(AUTH + path, opts);
  }
  async function mfaListFactors(){
    try { var r = await _mfaFetch('/user', { method:'GET' }); if (!r.ok) return { error:r.status }; var d = await r.json(); return { factors:(d && d.factors) || [] }; }
    catch(e){ return { error:'network' }; }
  }
  async function mfaDeleteFactor(id){ try { await _mfaFetch('/factors/'+encodeURIComponent(id), { method:'DELETE' }); } catch(e){} }
  async function mfaEnroll(){
    var r = await _mfaFetch('/factors', { method:'POST', body: JSON.stringify({ factor_type:'totp', friendly_name:'Authenticator (' + new Date().toISOString().slice(0,10) + ')' }) });
    var d = await r.json().catch(function(){ return {}; });
    if (!r.ok) return { error:(d && (d.msg||d.error_description||d.error)) || ('HTTP '+r.status) };
    return { id:d.id, qr:(d.totp && d.totp.qr_code) || '', secret:(d.totp && d.totp.secret) || '' };
  }
  // Challenge + verify a factor with a 6-digit code; on success GoTrue returns a
  // fresh AAL2 session, which we persist.
  async function mfaChallengeVerify(factorId, code){
    var c = await _mfaFetch('/factors/'+encodeURIComponent(factorId)+'/challenge', { method:'POST', body:'{}' });
    var cd = await c.json().catch(function(){ return {}; });
    if (!c.ok) return { error:(cd && (cd.msg||cd.error)) || ('challenge HTTP '+c.status) };
    var v = await _mfaFetch('/factors/'+encodeURIComponent(factorId)+'/verify', { method:'POST', body: JSON.stringify({ challenge_id:cd.id, code:String(code) }) });
    var vd = await v.json().catch(function(){ return {}; });
    if (!v.ok) return { error:(vd && (vd.msg||vd.error_description||vd.error)) || 'That code was not accepted.' };
    if (vd && vd.access_token) setSession(vd.access_token, vd.refresh_token || getRT());   // now AAL2
    return { ok:true };
  }
  // Prompt for a code and verify (loops until correct or the admin signs out).
  async function mfaCodePrompt(factorId){
    for(;;){
      var res = await dlgForm('Two-factor authentication',
        [{ key:'code', label:'6-digit code from your authenticator app', placeholder:'123456', validate:function(v){ return /^\d{6}$/.test(v) ? '' : 'Enter the 6-digit code.'; } }],
        { bodyHtml:'<p style="margin:0;">Enter the current code from your authenticator app to finish signing in.</p>', okText:'Verify', cancelText:'Sign out' });
      if (!res){ clearSession(); showLogin(); return false; }
      var vr = await mfaChallengeVerify(factorId, res.code);
      if (vr.ok) return true;
      await dlgAlert(vr.error || 'That code was not accepted. Try again.', { title:'Two-factor' });
    }
  }
  // Enforce enrollment when the admin has no factor. Fail open if the project
  // has not enabled TOTP MFA.
  async function mfaEnrollFlow(){
    var en = await mfaEnroll();
    if (en.error){
      window._mfaBanner = 'Two-factor is NOT enforced yet: enable TOTP MFA on the platform project (Supabase -> Authentication -> MFA), then every admin will be required to set it up at sign-in. (' + en.error + ')';
      return true;
    }
    var img = en.qr ? ('<img alt="QR code" src="' + en.qr + '" style="width:168px;height:168px;display:block;margin:10px auto;background:#fff;border-radius:8px;padding:6px;"/>') : '';
    var body = '<p style="margin:0 0 6px;">Set up two-factor authentication to secure the control plane. Required for all administrators.</p>'
      + '<ol style="margin:4px 0 8px 18px;padding:0;font-size:13px;line-height:1.6;">'
      +   '<li>Open an authenticator app (Google / Microsoft Authenticator, Authy, 1Password).</li>'
      +   '<li>Scan this QR code, or enter the key below.</li>'
      +   '<li>Type the 6-digit code it shows.</li>'
      + '</ol>' + img
      + (en.secret ? '<div style="text-align:center;font-size:12px;color:var(--muted);">Key: <code style="font-size:12px;word-break:break-all;">' + esc(en.secret) + '</code></div>' : '');
    for(;;){
      var res = await dlgForm('Set up two-factor',
        [{ key:'code', label:'6-digit code', placeholder:'123456', validate:function(v){ return /^\d{6}$/.test(v) ? '' : 'Enter the 6-digit code.'; } }],
        { bodyHtml:body, okText:'Turn on 2FA', cancelText:'Sign out' });
      if (!res){ await mfaDeleteFactor(en.id); clearSession(); showLogin(); return false; }
      var vr = await mfaChallengeVerify(en.id, res.code);
      if (vr.ok) return true;
      await dlgAlert(vr.error || 'That code was not accepted. Try again.', { title:'Set up two-factor' });
    }
  }
  // Gate the dashboard on AAL2. Returns true to proceed, false after aborting.
  async function requireMfa(){
    if (aalOf() === 'aal2') return true;                    // already stepped up this session
    var lf = await mfaListFactors();
    if (lf.error){                                          // could not read factors -> don't hard-lock
      window._mfaBanner = 'Could not verify two-factor status; proceeding. If this keeps happening, sign out and back in.';
      return true;
    }
    var factors = lf.factors || [];
    // Remove dangling unverified factors so they don't accumulate.
    factors.filter(function(f){ return f.status !== 'verified'; }).forEach(function(f){ mfaDeleteFactor(f.id); });
    var verified = factors.filter(function(f){ return f.factor_type === 'totp' && f.status === 'verified'; });
    return verified.length ? await mfaCodePrompt(verified[0].id) : await mfaEnrollFlow();
  }
  // Self-service reset (switching devices): remove the signed-in admin's factor
  // so they enroll a fresh one at the next sign-in.
  window.mfaResetSelf = async function(){
    var ok = await dlgConfirm('Remove your current authenticator? You will set up a new one the next time you sign in. Do this only if you are switching devices.', { title:'Reset two-factor', okText:'Remove authenticator' });
    if (!ok) return;
    var lf = await mfaListFactors();
    if (lf.error){ await dlgAlert('Could not reach the two-factor service. Try again.', { title:'Reset two-factor' }); return; }
    var totp = (lf.factors || []).filter(function(f){ return f.factor_type === 'totp'; });
    for (var i=0;i<totp.length;i++){ await mfaDeleteFactor(totp[i].id); }
    adminToast('Authenticator removed. Sign out and back in to set up a new one.');
  };
  // Set / change the signed-in admin's password (GoTrue PUT /user). The session
  // is already AAL2 here, so the update is allowed; afterwards they can sign in
  // with email + password instead of waiting for an email link.
  window.setMyPassword = async function(){
    var res = await dlgForm('Set a password', [
      { key:'pw1', label:'New password (at least 8 characters)', inputType:'password', placeholder:'New password' },
      { key:'pw2', label:'Confirm new password', inputType:'password', placeholder:'Re-enter it' }
    ], { okText:'Set password' });
    if (!res) return;
    var pw1 = res.pw1 || '', pw2 = res.pw2 || '';
    if (pw1.length < 8){ adminToast('Password must be at least 8 characters.'); return; }
    if (pw1 !== pw2){ adminToast('The two passwords do not match.'); return; }
    try {
      var r = await afetch(AUTH + '/user', { method:'PUT', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify({ password: pw1 }) });
      if (r.ok){ adminToast('Password set. You can now sign in with your email + password (plus your authenticator code).'); }
      else { var d = await r.json().catch(function(){ return {}; }); adminToast((d && (d.msg || d.error_description || d.error)) || 'Could not set the password.'); }
    } catch(e){ adminToast('Network error — please try again.'); }
  };

  // ---- Dashboard navigation (Phase 1 redesign) -------------------------------
  // The grouped left rail + per-section page-hero. Each entry drives both the
  // rail button and the hero (icon/eyebrow/title/subtitle) that nicTab() swaps
  // in. Keys match the existing .nic-panel data-panel values, so routing is
  // unchanged — only the chrome around the panels is new.
  var ICO = {
    home:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 21h18"/><path d="M5 21V8l7-5 7 5v13"/><path d="M9 21v-6h6v6"/></svg>',
    chat:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>',
    check:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
    gear:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/></svg>',
    add:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 7V4h16v3"/><path d="M9 20h6"/><path d="M12 4v16"/></svg>',
    db:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M3 5v14a9 3 0 0 0 18 0V5"/><path d="M3 12a9 3 0 0 0 18 0"/></svg>',
    users:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>',
    doc:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/></svg>',
    shield:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>'
  };
  var DASH_NAV = [
    { k:'nations',   grp:'Overview', label:'Nations',       icon:ICO.home,   eyebrow:'Control Plane', title:'Nations',          sub:'Every nation on the platform',                               count:true },
    { k:'support',   grp:'Overview', label:'Support',       icon:ICO.chat,   eyebrow:'Control Plane', title:'Support inbox',    sub:'Help requests mirrored from every nation',                   count:true },
    { k:'requests',  grp:'Overview', label:'Requests',      icon:ICO.check,  eyebrow:'Control Plane', title:'Build requests',   sub:'Development ticket queue' },
    { k:'provision', grp:'Overview', label:'Provision',     icon:ICO.gear,   eyebrow:'Control Plane', title:'Provision',        sub:'Set up a new nation across Supabase, GitHub, and Cloudflare' },
    { k:'addnation', grp:'Overview', label:'Add a nation',  icon:ICO.add,    eyebrow:'Control Plane', title:'Add a nation',     sub:'Register a nation in the platform directory' },
    { k:'migrations',grp:'Overview', label:'Migrations',    icon:ICO.db,     eyebrow:'Control Plane', title:'Fleet migrations', sub:'Run a SQL migration across every nation' },
    { k:'business',  grp:'Business', label:'Business profile', icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="2" y="7" width="20" height="14" rx="2"/><path d="M8 7V5a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>', eyebrow:'Business', title:'Business profile', sub:'Logo, business name, address and contacts used on invoices and contracts' },
    { k:'marketing', grp:'Business', label:'Marketing',     icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 11v2a2 2 0 0 0 2 2h2l5 4V5L7 9H5a2 2 0 0 0-2 2z"/><path d="M16 9a4 4 0 0 1 0 6M19 6a8 8 0 0 1 0 12"/></svg>', eyebrow:'Business', title:'Marketing', sub:'Nations directory, contacts and relationships' },
    { k:'resellers', grp:'Business', label:'Resellers',     icon:ICO.users,  eyebrow:'Business',      title:'Resellers',        sub:'Agreements, commission statements, and sales' },
    { k:'bookkeeping', grp:'Business', label:'Bookkeeping', icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 4h12a2 2 0 0 1 2 2v14H6a2 2 0 0 1-2-2z"/><path d="M18 20a2 2 0 0 0 2-2V8"/><path d="M8 8h6M8 12h6M8 16h4"/></svg>', eyebrow:'Business', title:'Bookkeeping', sub:'Double-entry ledger, HST, and Trial Balance / P&amp;L / Balance Sheet' },
    { k:'businessplan', grp:'Business', label:'Business plan', icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M3 3v18h18"/><path d="M7 15l4-5 3 3 5-7"/></svg>', eyebrow:'Business', title:'Business plan', sub:'Projections, cash flow, budget vs actual, and a presentable PDF / deck' },
    { k:'pricing',   grp:'Business', label:'Pricing',       icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>', eyebrow:'Business', title:'Pricing &amp; rates', sub:'Flat per-home plan, your hourly rate, and the travel rate schedule' },
    { k:'library',   grp:'System',   label:'Document library', icon:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/><path d="M9 7h7M9 11h5"/></svg>', eyebrow:'System', title:'Document library', sub:'Reference documents: audits, test checklists, procedures, guides and specifications' },
    { k:'sop',       grp:'System',   label:'Onboarding SOP',icon:ICO.doc,    eyebrow:'System',        title:'Onboarding SOP',   sub:'The standard operating procedure for onboarding a nation' },
    { k:'admins',    grp:'System',   label:'Administrators',icon:ICO.shield, eyebrow:'System',        title:'Administrators',   sub:'Platform administrators and two-factor' }
  ];
  function dashNavMeta(k){ for (var i=0;i<DASH_NAV.length;i++){ if (DASH_NAV[i].k===k) return DASH_NAV[i]; } return DASH_NAV[0]; }
  // Which top-level view is mounted, so the rail can route correctly from a
  // sub-view (nation detail / provision) instead of trying to toggle a panel
  // that only exists on the dashboard.
  var _view = 'login';
  var _pendingDashSection = '';     // section to open after showDashboard rebuilds
  var _supportActiveCount = null;   // active (new+open) platform support tickets, for the rail badge
  // Reusable grouped left rail, built from DASH_NAV. Count badges: Nations (live
  // count) and Support (active tickets, once fetched). Buttons route via
  // dash-nav so the rail works on the dashboard AND from sub-views.
  function railMarkup(activeKey){
    activeKey = activeKey || 'nations';
    var html = '', lastGrp = '';
    DASH_NAV.forEach(function(m){
      if (m.grp !== lastGrp){ html += '<div class="rail-grp">' + esc(m.grp) + '</div>'; lastGrp = m.grp; }
      var badge = '';
      if (m.k === 'nations') badge = '<span class="cnt">' + _nations.length + '</span>';
      else if (m.k === 'support' && _supportActiveCount != null && _supportActiveCount > 0) badge = '<span class="cnt">' + _supportActiveCount + '</span>';
      html += '<button type="button"' + (m.k === activeKey ? ' class="active"' : '') + ' data-act="dash-nav" data-tab="' + m.k + '">'
        + m.icon + '<span>' + esc(m.label) + '</span>' + badge + '</button>';
    });
    // Signed-in admin, surfaced on every page that shows the rail.
    var me = jwtEmail();
    html += '<div class="rail-me" title="' + esc(me) + '"><span class="rail-me-ic">' + ICO.shield + '</span>'
      + '<span class="rail-me-tx"><span class="rail-me-l">Signed in</span><span class="rail-me-e">' + esc(me) + '</span></span></div>';
    // Mobile hamburger: the nav collapses behind this toggle on narrow screens
    // (hidden on desktop via CSS). Shows the current section so it reads as a menu.
    var active = dashNavMeta(activeKey);
    var burger = '<button type="button" class="rail-burger" data-act="rail-toggle" aria-expanded="false" aria-label="Menu">'
      + '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M4 7h16M4 12h16M4 17h16"/></svg>'
      + '<span class="rail-burger-tx">Menu</span>'
      + '<span class="rail-burger-cur">' + esc(active ? active.label : '') + '</span>'
      + '</button>';
    return burger + '<div class="rail-items">' + html + '</div>';
  }
  // Wrap a sub-view's content in the dashboard shell so the rail persists.
  function dashShell(contentHtml, activeKey){
    return '<div class="shell"><nav class="rail">' + railMarkup(activeKey) + '</nav><div class="main">' + contentHtml + '</div></div>';
  }
  // Route a rail click: switch panels in place on the dashboard, else rebuild
  // the dashboard at that section (from a nation detail / provision sub-view).
  window.goDashSection = function(key){
    key = key || 'nations';
    if (_view === 'dashboard' && document.querySelector('.nic-panel[data-panel="' + key + '"]')){ window.nicTab(key); }
    else { _pendingDashSection = key; showDashboard(); }
  };
  // The dynamic inner HTML of .page-hero-tx for a section (icon is swapped
  // separately on #dash-hero-ic). esc() is defined earlier in this IIFE.
  function dashHeroTx(m){
    return '<div class="page-hero-eyebrow">' + esc(m.eyebrow) + '</div>'
      + '<h1>' + esc(m.title) + '</h1>'
      + '<p class="sub">' + esc(m.sub) + '</p>';
  }

  // ---- Views -----------------------------------------------------------------
  function showLogin(prefill){
    if(typeof window._asstRemoveFab === 'function') window._asstRemoveFab();
    app.className = 'wrap';
    app.innerHTML =
      '<h1>Platform admin sign-in</h1>'
      + '<p class="sub">Restricted to Nation Pathways platform administrators. Sign in with your password, or have a one-time link emailed to you.</p>'
      + '<label>Email address</label>'
      + '<input id="em" type="email" inputmode="email" autocomplete="username" placeholder="you@example.com" value="' + esc(prefill||'') + '"/>'
      + '<label>Password</label>'
      + '<input id="pw" type="password" autocomplete="current-password" placeholder="Your password"/>'
      + '<div class="msg" id="lmsg"></div>'
      + '<button class="btn" id="lbtn-pw" type="button">Sign in</button>'
      + '<button class="btn ghost" id="lbtn" type="button" style="margin-top:8px;">Email me a sign-in link instead</button>'
      + '<div class="foot">No password yet? Use the email link, then set one under Administrators &rarr; Password sign-in. Either way you&rsquo;ll still enter your 6-digit authenticator code. If you aren\'t an administrator, you won\'t be able to sign in.</div>';
    document.getElementById('lbtn').addEventListener('click', sendLink);
    document.getElementById('lbtn-pw').addEventListener('click', passwordSignIn);
    document.getElementById('pw').addEventListener('keydown', function(e){ if (e.key === 'Enter') passwordSignIn(); });
    document.getElementById('em').addEventListener('keydown', function(e){ if (e.key === 'Enter'){ var pw = document.getElementById('pw'); if (pw && pw.value) passwordSignIn(); else if (pw) pw.focus(); } });
  }
  function setMsg(id, t, k){ var el = document.getElementById(id); if (el){ el.className = 'msg ' + (k||'err'); el.textContent = t; } }
  // Success message with an inline "View PDF" link (opens a blob URL in a new tab).
  function setMsgWithView(id, text, url){
    var el = document.getElementById(id); if (!el) return;
    el.className = 'msg ok';
    el.innerHTML = esc(text) + ' <a href="' + url + '" target="_blank" rel="noopener" style="font-weight:700;text-decoration:underline;color:inherit;">View PDF &rarr;</a>';
  }

  // ---- Branded modal dialogs (replace native alert/confirm/prompt) -----------
  // The browser's own alert()/confirm()/prompt() render an unbranded
  // "admin.fnhub.app says" box. These build DOM styled to the panel brand
  // (--ink header, --accent primary button) and return Promises so the async
  // invoice/flow code can `await` them. CSP is script-src 'self', so listeners
  // are wired directly (no inline handlers).
  function _dlgEnsureStyle(){
    if (document.getElementById('dlg-style')) return;
    var s = document.createElement('style'); s.id = 'dlg-style';
    s.textContent =
      '.dlg-ov{position:fixed;inset:0;background:rgba(17,17,16,.55);display:flex;align-items:center;justify-content:center;z-index:9999;padding:18px;}'
    + '.dlg{background:var(--surface);border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.3);max-width:440px;width:100%;overflow:hidden;animation:dlgin .12s ease-out;}'
    + '@keyframes dlgin{from{opacity:0;transform:translateY(8px)}to{opacity:1;transform:none}}'
    + '.dlg-hd{background:var(--dark,#223F35);color:#fff;padding:12px 18px;font-weight:700;font-size:14px;display:flex;align-items:center;gap:8px;}'
    + '.dlg-hd .dot{width:8px;height:8px;border-radius:50%;background:var(--accent);flex-shrink:0;}'
    + '.dlg-x{margin-left:auto;flex-shrink:0;background:transparent;border:0;color:#fff;opacity:.72;font-size:22px;line-height:1;cursor:pointer;padding:0 2px;}'
    + '.dlg-x:hover{opacity:1;}'
    + '.dlg-bd{padding:16px 18px;font-size:14px;color:var(--ink);white-space:pre-wrap;line-height:1.5;}'
    + '.dlg-bd label{display:block;font-size:12px;font-weight:600;color:var(--muted);margin:12px 0 4px;white-space:normal;}'
    + '.dlg-err{color:var(--danger);font-size:12px;margin-top:6px;min-height:14px;}'
    + '.dlg-ft{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;padding:4px 18px 16px;}'
    + '.dlg-ft .btn{margin-top:0;padding:9px 16px;font-size:14px;}';
    document.head.appendChild(s);
  }
  function _dlgOpen(opts){
    _dlgEnsureStyle();
    return new Promise(function(resolve){
      var ov = document.createElement('div'); ov.className = 'dlg-ov';
      var html = '<div class="dlg-hd"><span class="dot"></span>' + esc(opts.title || 'Nation Pathways') + '<button type="button" class="dlg-x" id="dlg-x" aria-label="Close">&times;</button></div>'
        + '<div class="dlg-bd">' + (opts.bodyHtml || esc(opts.message || ''));
      if (opts.fields){
        opts.fields.forEach(function(f){
          html += '<label for="dlg-f-' + esc(f.key) + '">' + esc(f.label || '') + '</label>';
          if (f.type === 'textarea'){
            html += '<textarea id="dlg-f-' + esc(f.key) + '" rows="' + (f.rows || 4) + '"'
              + (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '')
              + ' style="width:100%;box-sizing:border-box;resize:vertical;font-family:inherit;font-size:14px;padding:10px 12px;border:1px solid var(--hair);border-radius:9px;">'
              + esc(f.defaultValue == null ? '' : f.defaultValue) + '</textarea>';
          } else {
            html += '<input id="dlg-f-' + esc(f.key) + '" type="' + (f.inputType || 'text') + '" value="' + esc(f.defaultValue == null ? '' : f.defaultValue) + '"'
              + (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '')
              + (f.step ? ' step="' + esc(f.step) + '"' : '') + '/>';
          }
        });
        html += '<div class="dlg-err" id="dlg-err"></div>';
      } else if (opts.prompt){
        html += '<label>' + esc(opts.label || '') + '</label>'
          + '<input id="dlg-input" type="' + (opts.inputType || 'text') + '" value="' + esc(opts.defaultValue == null ? '' : opts.defaultValue) + '"'
          + (opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '')
          + (opts.step ? ' step="' + esc(opts.step) + '"' : '') + '/>'
          + '<div class="dlg-err" id="dlg-err"></div>';
      }
      html += '</div><div class="dlg-ft">';
      if (opts.cancel !== false) html += '<button class="btn ghost" type="button" id="dlg-cancel">' + esc(opts.cancelText || 'Cancel') + '</button>';
      // Optional extra footer actions (resolve the promise with {__action:key}).
      (opts.extraActions || []).forEach(function(a, i){ html += '<button class="btn ghost" type="button" data-dlg-extra="' + i + '">' + esc(a.label || '') + '</button>'; });
      html += '<button class="btn" type="button" id="dlg-ok">' + esc(opts.okText || 'OK') + '</button></div>';
      var box = document.createElement('div'); box.className = 'dlg'; box.innerHTML = html;
      ov.appendChild(box); document.body.appendChild(ov);
      var input = box.querySelector('#dlg-input') || box.querySelector('.dlg-bd input');
      var errEl = box.querySelector('#dlg-err');
      if (input){ try { input.focus(); input.select(); } catch(e){} }
      function done(val){ if (ov.parentNode) ov.parentNode.removeChild(ov); document.removeEventListener('keydown', onKey); resolve(val); }
      function ok(){
        if (opts.fields){
          var out = {};
          for (var i = 0; i < opts.fields.length; i++){
            var f = opts.fields[i];
            var el = box.querySelector('#dlg-f-' + f.key);
            var val = (el && el.value || '').trim();
            if (f.validate){ var em = f.validate(val, out); if (em){ if (errEl) errEl.textContent = em; if (el){ try { el.focus(); } catch(e){} } return; } }
            out[f.key] = val;
          }
          done(out);
        } else if (opts.prompt){
          var v = (input && input.value || '').trim();
          if (opts.validate){ var m = opts.validate(v); if (m){ if (errEl) errEl.textContent = m; return; } }
          done(v);
        } else done(true);
      }
      function cancel(){ done((opts.prompt || opts.fields) ? null : false); }
      var okBtn = box.querySelector('#dlg-ok'); if (okBtn) okBtn.onclick = ok;
      var cBtn = box.querySelector('#dlg-cancel'); if (cBtn) cBtn.onclick = cancel;
      var xBtn = box.querySelector('#dlg-x'); if (xBtn) xBtn.onclick = cancel;
      (opts.extraActions || []).forEach(function(a, i){
        var xb = box.querySelector('[data-dlg-extra="' + i + '"]');
        if (xb) xb.onclick = function(){
          var out = { __action: a.key };
          if (opts.fields){ opts.fields.forEach(function(f){ var el = box.querySelector('#dlg-f-' + f.key); out[f.key] = (el && el.value || '').trim(); }); }
          done(out);
        };
      });
      ov.addEventListener('click', function(e){ if (e.target === ov) cancel(); });
      function onKey(e){ if (e.key === 'Escape'){ e.preventDefault(); cancel(); } else if (e.key === 'Enter' && !(e.target && e.target.tagName === 'TEXTAREA')){ e.preventDefault(); ok(); } }
      document.addEventListener('keydown', onKey);
    });
  }
  function dlgAlert(message, opts){ opts = opts || {}; return _dlgOpen({ title: opts.title, message: message, bodyHtml: opts.bodyHtml, cancel: false, okText: opts.okText || 'OK' }); }
  function dlgConfirm(message, opts){ opts = opts || {}; return _dlgOpen({ title: opts.title, message: message, bodyHtml: opts.bodyHtml, okText: opts.okText || 'Confirm', cancelText: opts.cancelText }); }
  function dlgPrompt(label, defaultValue, opts){ opts = opts || {}; return _dlgOpen({ title: opts.title, message: opts.message || '', bodyHtml: opts.bodyHtml, prompt: true, label: label, defaultValue: defaultValue, inputType: opts.inputType, step: opts.step, placeholder: opts.placeholder, validate: opts.validate, okText: opts.okText || 'Save' }); }
  // Multi-field branded form. fields: [{key,label,inputType,defaultValue,step,placeholder,validate(value,soFar)->errMsg|''}].
  // Resolves an object of {key:value} on OK, or null on cancel.
  function dlgForm(title, fields, opts){ opts = opts || {}; return _dlgOpen({ title: title, message: opts.message || '', bodyHtml: opts.bodyHtml, fields: fields, okText: opts.okText || 'Save', cancel: opts.cancel, cancelText: opts.cancelText, extraActions: opts.extraActions }); }

  async function sendLink(){
    var em = (document.getElementById('em').value || '').trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)) { setMsg('lmsg','Please enter a valid email address.'); return; }
    var btn = document.getElementById('lbtn'); btn.disabled = true; btn.textContent = 'Sending…';
    try {
      var r = await fetch(AUTH + '/otp?redirect_to=' + encodeURIComponent(REDIRECT), { method:'POST', headers:{ apikey:ANON, 'Content-Type':'application/json' }, body: JSON.stringify({ email: em, create_user: true }) });
      if (r.ok) {
        app.innerHTML = '<div class="center"><div style="font-size:40px;">📧</div><h1>Check your email</h1>'
          + '<p class="sub">A sign-in link was sent to <b>' + esc(em) + '</b>. Open it on this device.</p>'
          + '<button class="btn ghost" type="button" data-act="reload">Back</button></div>';
      } else { var d = await r.json().catch(function(){return{};}); setMsg('lmsg', (d && (d.msg||d.error_description||d.error)) || 'Could not send the link.'); btn.disabled=false; btn.textContent='Email me a sign-in link'; }
    } catch(e){ setMsg('lmsg','Network error. Please try again.'); btn.disabled=false; btn.textContent='Email me a sign-in link'; }
  }
  // Password sign-in (GoTrue grant_type=password). Returns an AAL1 session;
  // showDashboard then steps it up to AAL2 via the existing TOTP gate, so 2FA is
  // still enforced regardless of sign-in method. Magic link remains available.
  async function passwordSignIn(){
    var em = (document.getElementById('em').value || '').trim();
    var pwEl = document.getElementById('pw'); var pw = pwEl ? pwEl.value : '';
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)){ setMsg('lmsg','Please enter a valid email address.'); return; }
    if (!pw){ setMsg('lmsg','Enter your password, or use the email sign-in link below.'); return; }
    var btn = document.getElementById('lbtn-pw'); if (btn){ btn.disabled = true; btn.textContent = 'Signing in…'; }
    try {
      var r = await fetch(AUTH + '/token?grant_type=password', { method:'POST', headers:{ apikey:ANON, 'Content-Type':'application/json' }, body: JSON.stringify({ email: em, password: pw }) });
      var d = await r.json().catch(function(){ return {}; });
      if (r.ok && d.access_token){ setSession(d.access_token, d.refresh_token); showDashboard(); return; }
      var m = String((d && (d.error_description || d.msg || d.error)) || '').toLowerCase();
      if (/invalid|credential|grant/.test(m)) setMsg('lmsg','Email or password is incorrect. If you haven\'t set a password yet, use the email sign-in link below, then set one under Administrators.');
      else setMsg('lmsg', (d && (d.error_description || d.msg)) || 'Could not sign in.');
      if (btn){ btn.disabled = false; btn.textContent = 'Sign in'; }
    } catch(e){ setMsg('lmsg','Network error. Please try again.'); if (btn){ btn.disabled = false; btn.textContent = 'Sign in'; } }
  }

  async function showDashboard(){
    app.innerHTML = '<div class="center"><p class="sub">Checking access…</p></div>';
    // Gate: RLS only returns super_admins rows to actual admins.
    var meEmail = jwtEmail();
    var r = await api('GET', '/super_admins?select=email,added_by,added_at&order=added_at');
    if (r.status === 401){ clearSession(); showLogin(); return; }
    var admins = r.ok ? await r.json().catch(function(){return[];}) : [];
    var amAdmin = admins.some(function(a){ return String(a.email||'').toLowerCase() === meEmail; });
    if (!amAdmin){
      app.className = 'wrap';
      app.innerHTML = '<div class="center"><div style="font-size:40px;">🚫</div><h1>Not authorized</h1>'
        + '<p class="sub">' + esc(meEmail) + ' is not a platform administrator.</p>'
        + '<button class="btn" type="button" data-act="logout">Sign out</button></div>';
      return;
    }
    // Two-factor step-up (AAL2) before anything renders. Aborts (signs out) if
    // the admin cancels the code / enrollment prompt.
    var mfaOk = await requireMfa();
    if (!mfaOk) return;
    document.getElementById('btn_out').style.display = '';
    app.className = 'dash';   // dashboard uses the full-width rail shell; login/auth views stay narrow (.wrap)

    // Load nations.
    var nr = await api('GET', '/nations?select=*&order=created_at.desc');
    var nations = nr.ok ? await nr.json().catch(function(){return[];}) : [];
    _nations = nations;

    // Active support tickets (new + open) for the rail badge. Best-effort: a
    // missing inbox table or RLS denial just leaves the badge off.
    try {
      var scr = await api('GET', '/platform_support_tickets?select=id&platform_status=in.(new,open)');
      if (scr.ok) _supportActiveCount = (await scr.json().catch(function(){ return []; })).length;
    } catch (_sc){ /* leave _supportActiveCount as-is */ }

    // Load per-nation usage (push-reported by each nation's app). Keyed by
    // subdomain; absent until a nation manager has opened Settings -> Nation.
    var ur = await api('GET', '/nation_usage?select=*');
    var usageRows = ur.ok ? await ur.json().catch(function(){return[];}) : [];
    var usageBySub = {};
    usageRows.forEach(function(u){ if (u && u.subdomain) usageBySub[u.subdomain] = u; });

    // Platform summary for the strip.
    var activeCount = nations.filter(function(n){ return (n.status || '') === 'active'; }).length;
    var totDb = 0, totFiles = 0, totCost = 0;
    nations.forEach(function(n){
      var u = usageBySub[n.subdomain];
      if (u){ totDb += Number(u.database_bytes) || 0; totFiles += Number(u.storage_bytes) || 0; }
      totCost += estCost(n, u).total;
    });
    totCost = Math.round(totCost * 100) / 100;

    var panel = function(k, html, active){ return '<div class="nic-panel' + (active ? ' active' : '') + '" data-panel="' + k + '">' + html + '</div>'; };
    var kpi = function(l, v, m, ico){ return '<div class="dash-kpi"><div class="l">' + (ico||'') + '<span>' + esc(l) + '</span></div><div class="v">' + v + '</div><div class="m">' + esc(m) + '</div></div>'; };
    var MONEY_ICO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v20M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/></svg>';
    // Grouped left rail, built from DASH_NAV (nations selected by default).
    var railHtml = railMarkup('nations');
    // Overview KPI cards (replace the flat .nic-strip tiles), shown atop Nations.
    var kpisHtml = '<div class="dash-kpis">'
      + kpi('Nations', String(nations.length), 'across all regions', ICO.home)
      + kpi('Active', String(activeCount), 'live subscriptions', ICO.check)
      + kpi('Data usage', esc(fmtBytes(totDb)), esc(fmtBytes(totFiles)) + ' files', ICO.db)
      + kpi('Est. hosting', _money(totCost) + ' CAD', 'this month', MONEY_ICO)
      + '</div>';
    var _ref = _refFromUrl(window.PLATFORM_SUPABASE_URL || '') || '';
    var nav0 = DASH_NAV[0];

    app.innerHTML =
      '<div class="shell">'
      + '<nav class="rail">' + railHtml + '</nav>'
      + '<div class="main">'
      // page-hero: the icon + eyebrow + title + subtitle swap per section via
      // nicTab() (#dash-hero-ic / #dash-hero-tx). The signed-in identity and the
      // control-plane project ref (one click to copy — needed for the platform
      // SQL editor, workflow inputs and function deploys) stay in the actions.
      +   '<div class="page-hero">'
      +     '<div class="page-hero-ic" id="dash-hero-ic">' + nav0.icon + '</div>'
      +     '<div class="page-hero-tx" id="dash-hero-tx">' + dashHeroTx(nav0) + '</div>'
      +     '<div class="page-hero-actions">'
      +       '<span class="page-hero-who">signed in as <code>' + esc(meEmail) + '</code></span>'
      +       (_ref ? '<button class="btn sm ghost" type="button" data-act="copy-text" data-copy="' + esc(_ref) + '">Project ref <code id="plat-ref">' + esc(_ref) + '</code> &#8690;</button>' : '')
      +     '</div>'
      +   '</div>'
      + '<div style="margin-top:4px;">'
      +   panel('nations',   kpisHtml + nationsCard(nations, usageBySub), true)
      // Support renders lazily the first time its tab opens (fetches the
      // aggregated inbox from the control plane).
      +   panel('support',  '<div id="ps-root"><p class="sub" style="margin-top:14px;">Loading support inbox...</p></div>', false)
      +   panel('requests', '<div id="rq-root"><p class="sub" style="margin-top:14px;">Loading&hellip;</p></div>', false)
      // The wizard stays expanded; the three long reference guides collapse
      // into <details> cards so the tab is scannable (they had grown into one
      // very long scroll).
      +   panel('provision', provisionCard()
              + foldCard('Adding a nation — step by step', 'The full workflow across Supabase, GitHub, and Cloudflare', addNationStepsCard())
              + foldCard('Email delivery setup — Microsoft 365 (Graph) & Resend', 'Provider-side setup; day-to-day config lives in each nation\'s Email Config tab', emailSetupCard())
              + foldCard('Support login setup — the "Enter" button', 'Per-nation signing keys for platform support sessions', supportLoginSetupCard())
              + foldCard('Support inbox setup — Dashboard → Support', 'Mirror nations\' help requests into one aggregated worklist', supportInboxSetupCard()), false)
      +   panel('sop', onboardingSopCard(), false)
      +   panel('addnation', addNationCard(), false)
      +   panel('migrations', migrationsCard(nations), false)
      // Business profile + Resellers render lazily (reseller.js) on first open.
      +   panel('business', '<div id="biz-root"><p class="sub" style="margin-top:14px;">Loading&hellip;</p></div>', false)
      +   panel('marketing', '<div id="mk-root"><p class="sub" style="margin-top:14px;">Loading&hellip;</p></div>', false)
      +   panel('resellers', '<div id="rs-root"><p class="sub" style="margin-top:14px;">Loading…</p></div>', false)
      +   panel('bookkeeping', '<div id="bk-root"><p class="sub" style="margin-top:14px;">Loading&hellip;</p></div>', false)
      +   panel('businessplan', '<div id="bp-root"><p class="sub" style="margin-top:14px;">Loading&hellip;</p></div>', false)
      +   panel('pricing',   '<div id="pricing-root"><p class="sub" style="margin-top:14px;">Loading&hellip;</p></div>', false)
      +   panel('library',   '<div id="lib-root"><p class="sub" style="margin-top:14px;">Loading&hellip;</p></div>', false)
      +   panel('admins',    adminsCard(admins, meEmail), false)
      + '</div>'   // panels wrapper
      + '</div>'   // .main
      + '</div>';  // .shell
    _view = 'dashboard';
    wireAddNation();
    if(typeof window._asstEnsureFab === 'function') window._asstEnsureFab();   // floating admin assistant
    // If we arrived here from a sub-view's rail click, open that section.
    if (_pendingDashSection){ var _ps = _pendingDashSection; _pendingDashSection = ''; if (typeof window.nicTab === 'function') window.nicTab(_ps); }
    // Fill each nation's "Sold by" line (reseller.js loads the reseller data).
    if (typeof window.rsDecorateNations === 'function') window.rsDecorateNations();
    // Surface the fail-open two-factor warning (set by requireMfa) if present.
    if (window._mfaBanner){
      var _hero = document.querySelector('.page-hero');
      if (_hero){
        var _w = document.createElement('div');
        _w.style.cssText = 'margin-top:12px;padding:10px 12px;background:#fdecec;border:1px solid #f5c2c2;border-radius:8px;color:#b91c1c;font-size:12px;line-height:1.5;';
        _w.textContent = '⚠ ' + window._mfaBanner;
        _hero.insertAdjacentElement('afterend', _w);
      }
      window._mfaBanner = '';
    }
  }

  // Human byte formatter for the admin panel (mirrors the nation app's _duFmtBytes).
  function fmtBytes(b){
    if (b == null) return '—';
    b = Number(b) || 0;
    if (b < 1024 * 1024)        return (b / 1024).toFixed(0) + ' KB';
    if (b < 1024 * 1024 * 1024) return (b / 1024 / 1024).toFixed(1) + ' MB';
    return (b / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  function timeAgo(iso){
    try {
      var t = new Date(iso).getTime(); if (!t) return '';
      var s = Math.floor((Date.now() - t) / 1000);
      if (s < 60)    return 'just now';
      if (s < 3600)  return Math.floor(s / 60) + 'm ago';
      if (s < 86400) return Math.floor(s / 3600) + 'h ago';
      return Math.floor(s / 86400) + 'd ago';
    } catch(e){ return ''; }
  }
  function usageCell(u){
    if (!u) return '<span style="color:var(--muted);font-style:italic;">not reported</span>';
    return '<div style="font-variant-numeric:tabular-nums;line-height:1.35;">'
      + '<div>' + esc(fmtBytes(u.database_bytes)) + ' <span style="color:var(--muted);">db</span></div>'
      + '<div>' + esc(fmtBytes(u.storage_bytes)) + ' <span style="color:var(--muted);">files</span></div>'
      + ((u.sms_month_count != null || u.sms_lifetime_count != null)
          ? '<div>' + Number(u.sms_month_count || 0).toLocaleString('en-CA') + ' <span style="color:var(--muted);">texts/mo</span>'
            + (u.sms_lifetime_count != null ? ' <span style="color:var(--muted);">(' + Number(u.sms_lifetime_count).toLocaleString('en-CA') + ' total)</span>' : '')
            + '</div>'
          : '')
      + '<div style="font-size:10px;color:var(--muted);">' + esc(timeAgo(u.reported_at)) + '</div>'
      + '</div>';
  }
  // One editable USD->CAD rate for the hosting estimate (invoices are CAD).
  var USD_CAD = 1.38;
  // Per-nation monthly hosting-cost model, in USD (converted to CAD below).
  // NOTE: the 100 GB file-storage and 8 GB database allowances are SHARED across
  // the whole Supabase ORGANIZATION, not granted per project -- overage is billed
  // org-wide, so the per-nation overage here is an attribution/estimate, not a
  // per-project invoice. The $25 Pro organization fee is likewise shared and is
  // divided across the live nations.
  var SUPA_COST = {
    computeUsd:      15,     // Supabase compute, per live project (USD/mo)
    proOrgUsd:       25,     // Pro organization fee (USD/mo) -- SHARED, divided by live nations
    twilioNumberUsd: 1.15,   // dedicated Twilio number (USD/mo)
    signinSmsUsd:    10,     // typical sign-in / 2FA texts (USD/mo)
    helpChatUsd:     3,      // help chat (support-chat) usage (USD/mo)
    emailUsd:        2,      // transactional email (USD/mo)
    dbIncludedGB: 8, storageIncludedGB: 100, dbOverPerGB: 0.125, storageOverPerGB: 0.0213
  };
  // Sonnet 5.5 token pricing (USD per million). Single source, shared with the
  // per-nation AI-usage display.
  var AI_RATES = { inPerM: 2, outPerM: 10 };
  function aiCostUsd(inTok, outTok){
    return ((Number(inTok) || 0) / 1e6) * AI_RATES.inPerM + ((Number(outTok) || 0) / 1e6) * AI_RATES.outPerM;
  }
  // Estimated monthly hosting cost for a nation, in CAD. A nation costs nothing
  // until it has a live project (supabase_url set) -- a bare "provisioning"
  // registry row is $0. Fixed USD pieces (compute + shared Pro-org share + Twilio
  // number + typical sign-in SMS + help chat + email) plus this nation's ACTUAL
  // AI usage (reported tokens, step 4b) and any Supabase overage, all converted
  // to CAD at USD_CAD. Breakdown fields (base/ai/over) are also in CAD.
  function estCost(n, u){
    var live = !!(n && n.supabase_url);
    if (!live) return { live: false, currency: 'CAD', base: 0, ai: 0, over: 0, usd: 0, total: 0 };
    var liveCount = 1;
    try { liveCount = (_nations || []).filter(function(x){ return !!(x && x.supabase_url); }).length || 1; } catch (e) {}
    var fixedUsd = SUPA_COST.computeUsd + (SUPA_COST.proOrgUsd / liveCount)
      + SUPA_COST.twilioNumberUsd + SUPA_COST.signinSmsUsd + SUPA_COST.helpChatUsd + SUPA_COST.emailUsd;
    var aiUsd = u ? aiCostUsd(u.ai_input_tokens, u.ai_output_tokens) : 0;
    var overUsd = 0;
    if (u){
      var dbGB = (Number(u.database_bytes) || 0) / 1073741824;
      var stGB = (Number(u.storage_bytes)  || 0) / 1073741824;
      overUsd += Math.max(0, dbGB - SUPA_COST.dbIncludedGB) * SUPA_COST.dbOverPerGB;
      overUsd += Math.max(0, stGB - SUPA_COST.storageIncludedGB) * SUPA_COST.storageOverPerGB;
    }
    var toCad = function(x){ return Math.round(x * USD_CAD * 100) / 100; };
    var usd = fixedUsd + aiUsd + overUsd;
    return {
      live: true, currency: 'CAD',
      base:  toCad(fixedUsd),
      ai:    toCad(aiUsd),
      over:  toCad(overUsd),
      usd:   Math.round(usd * 100) / 100,
      total: toCad(usd)
    };
  }

  // Two-letter initials for an identity-cell avatar (first letters of the first
  // two words, else the first two characters).
  function stdInitials(s){
    var p = String(s||'').trim().split(/\s+/).filter(Boolean);
    if (p.length >= 2) return (p[0][0] + p[1][0]);
    return String(s||'?').replace(/[^A-Za-z0-9]/g,'').slice(0,2) || '?';
  }
  function nationsCard(nations, usageBySub){
    usageBySub = usageBySub || {};
    var totLive = 0, totBase = 0, totOver = 0, totAi = 0;
    var rows = nations.length ? nations.map(function(n, i){
      var st = n.status || 'provisioning';
      var mods = Object.keys(n.modules_licensed || {}).filter(function(k){ return n.modules_licensed[k]; });
      var u = usageBySub[n.subdomain];
      var c = estCost(n, u);
      if (c.live) totLive++;
      totBase += c.base; totOver += c.over; totAi += (c.ai || 0);
      var costBits = c.live ? [_money(c.base) + ' base'] : [];
      if (c.live && c.ai > 0)   costBits.push(_money(c.ai) + ' AI');
      if (c.live && c.over > 0) costBits.push(_money(c.over) + ' over');
      var costLine = '<div style="font-size:11px;margin-top:4px;padding-top:4px;border-top:1px dotted var(--line);' + (c.live ? '' : 'color:var(--muted);') + '">'
        + (c.live
            ? '<b>' + _money(c.total) + '</b>/mo CAD <span style="color:var(--muted);">(' + costBits.join(' + ') + ')</span>'
            : 'no project &middot; $0')
        + '</div>';
      // The whole row opens the nation's information card (data-act=configure);
      // Open / Enter / Suspend live inside that card (Dashboard -> Overview).
      return '<tr class="clickable" data-act="configure" data-id="' + esc(n.id) + '">'
        + '<td><div class="std-id"><div class="std-id-av' + (i % 2 ? ' alt' : '') + '">' + esc(stdInitials(n.display_name)) + '</div>'
        +   '<div><div class="std-id-main">' + esc(n.display_name) + (ONBOARDING_NORM(n.onboarding_status) !== 'not_started' ? onboardingBadge(n.onboarding_status) : '') + '</div>'
        +   '<div class="std-id-sub">' + esc(n.subdomain) + '.fnhub.app</div>'
        +   '<div class="std-id-sub" data-sold-sub="' + esc(n.subdomain) + '" style="margin-top:2px;"></div></div></div></td>'
        + '<td><span class="pill ' + esc(st) + '">' + esc(st) + '</span></td>'
        + '<td style="font-size:11px;color:var(--muted);max-width:220px;">' + esc(mods.join(', ') || '—') + '</td>'
        + '<td style="font-size:12px;">' + usageCell(u) + costLine + '</td>'
        + '<td class="std-rowend"><span class="std-chev">&rsaquo;</span></td></tr>';
    }).join('') : '<tr><td colspan="5" class="empty">No nations yet. Add one below.</td></tr>';
    var grand = Math.round((totBase + totOver + totAi) * 100) / 100;
    var summary = nations.length
      ? '<div style="display:flex;flex-wrap:wrap;gap:8px 18px;align-items:baseline;margin-top:14px;padding-top:12px;border-top:1px solid var(--line);">'
        +   '<div style="font-size:16px;font-weight:800;">Est. hosting cost: ' + _money(grand) + '/mo CAD</div>'
        +   '<div style="font-size:12px;color:var(--muted);">' + totLive + ' live project' + (totLive === 1 ? '' : 's') + ' &middot; ' + _money(totBase) + ' base' + (totAi > 0 ? ' + ' + _money(totAi) + ' AI usage' : '') + (totOver > 0 ? ' + ' + _money(totOver) + ' overage' : '') + '</div>'
        + '</div>'
        + '<p class="sub" style="margin:6px 0 0;font-size:11px;">Per live nation (CAD, converted from USD at ' + USD_CAD + '): Supabase compute $' + SUPA_COST.computeUsd + ', a share of the $' + SUPA_COST.proOrgUsd + ' Pro <b>organization</b> fee (divided across live nations), Twilio number $' + SUPA_COST.twilioNumberUsd + ', typical sign-in texts $' + SUPA_COST.signinSmsUsd + ', help chat $' + SUPA_COST.helpChatUsd + ', email $' + SUPA_COST.emailUsd + ', plus the nation\'s actual AI token usage (reported) and any Supabase overage. The 100 GB storage and 8 GB database allowances are <b>shared across the whole Supabase organization</b>, not per project, so overage ($0.125/GB db, $0.0213/GB storage) is an attribution estimate. A provisioning-only registry row is $0. Usage is reported by each nation\'s app when a manager opens Settings &rarr; Nation. Editable per statement on the Resellers tab.</p>'
      : '';
    return '<div class="std-table-card"><div class="std-scroll"><table class="std-table">'
      + '<thead><tr><th>Nation</th><th>Status</th><th>Licensed modules</th><th>Usage &amp; est. cost</th><th></th></tr></thead>'
      + '<tbody>' + rows + '</tbody></table></div></div>'
      + summary;
  }

  // Sequential, numbered reference of the full "add a nation" workflow across
  // all three surfaces (Supabase, GitHub, Cloudflare). Static guide (no per-
  // nation step tracking). Each step is tagged Automated (the platform already
  // does it) or Manual (an external cloud action the operator performs).
  function stepTag(kind){
    return kind === 'auto'
      ? '<span class="pill" style="font-size:9px;background:#dcfce7;color:#166534;">Automated</span>'
      : '<span class="pill" style="font-size:9px;background:#f4f4f0;color:#696960;">Manual</span>';
  }
  // Collapsible reference card (native <details>): title + one-line subtitle
  // always visible; the body expands on click. Keeps the Provision tab short.
  function foldCard(title, sub, bodyHtml){
    return '<details class="card" style="margin-top:12px;">'
      + '<summary style="cursor:pointer;list-style:none;display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;">'
      +   '<h3 style="margin:0;display:inline;">' + title + '</h3>'
      +   '<span style="font-size:11px;color:var(--muted);">' + sub + ' &middot; <u>show / hide</u></span>'
      + '</summary>'
      + '<div style="margin-top:10px;">' + bodyHtml + '</div>'
      + '</details>';
  }

  function addNationStepsCard(){
    // [ title, kind('auto'|'manual'), html ]
    var steps = [
      ['Register the nation', 'manual',
        'Fill in the <b>Add a nation</b> card below (subdomain, display name, short code). Creates the registry row and reserves <code>&lt;subdomain&gt;.fnhub.app</code>.'],
      ['Create its Supabase project', 'manual',
        'Stand up a fresh <b>database-per-nation</b> project: ' + extLink(LINKS.supaNew, 'Supabase &rarr; New project') + '. Then grab the ref, URL, anon + service_role keys from ' + extLink(LINKS.supaApi, 'Settings &rarr; API') + '.'],
      ['Provision (schema, bucket, first ED)', 'auto',
        'Click <b>Provision this nation</b> below. The platform replays the bootstrap schema, creates the <code>housing-files</code> storage bucket, seeds the first ED, and writes the registry row &mdash; one action. (Requires <code>SB_MGMT_TOKEN</code> set on the platform function.) The service_role key is used once and never stored.'],
      ['Set the AI Assistant key (the platform owner\'s key, from this panel)', 'auto',
        'Open the nation\'s <b>Dashboard &rarr; Config &rarr; AI Assistant key</b> and paste <b>the platform owner\'s (Nation Pathways\') Anthropic key</b> &mdash; the panel writes it onto the nation project for you (no Supabase dashboard visit). The nation does <b>not</b> supply or pay for an AI key; Nation Pathways owns the Anthropic account and absorbs usage (the AI add-on fee covers it, and the help chat runs on every plan). Also run the <code>hs_data_usage</code> migration on the project (the <b>Migrations</b> tab can push it fleet-wide) so this panel\'s usage + AI-cost column fills in.'],
      ['Set up email notifications (from this panel)', 'auto',
        'Open the nation\'s <b>Dashboard &rarr; Email Config</b>: pick the provider, fill the From identity + reply-to, <b>Save changes</b>, then click <b>Apply to project</b> (with the provider API key) &mdash; the panel writes the <code>EMAIL_*</code> secrets onto the nation project. The provider-side setup (Entra app for Graph, domain verification for Resend) is manual &mdash; <b>see the &ldquo;Email delivery setup&rdquo; guide below</b>.'],
      ['Deploy the Edge Functions to the project', 'manual',
        'In ' + extLink(LINKS.gh, 'GitHub Actions') + ' run the <b>&ldquo;Deploy Supabase Edge Functions&rdquo;</b> workflow with the nation\'s <b>project ref</b> in the <code>project_ref</code> input (copy the ref from <b>Dashboard &rarr; Config</b>). Pushes to <code>main</code> auto-deploy only to the <code>SUPABASE_PROJECT_ID</code> repo-secret project, so other nations need this manual run per functions change. CLI alternative: <code>supabase functions deploy --project-ref &lt;ref&gt;</code> (' + extLink(LINKS.supaCli, 'docs') + '). Control-plane-only functions (<code>provision-nation</code>, <code>report-nation-usage</code>) are excluded by design.'],
      ['Point the subdomain at the app (Cloudflare)', 'manual',
        'The app itself deploys once and serves <b>every</b> nation by hostname &mdash; but <code>&lt;subdomain&gt;.fnhub.app</code> won\'t resolve until you attach it. In the ' + extLink(LINKS.cf, 'Cloudflare dashboard') + ': <b>Workers &amp; Pages &rarr; clfn-housing-app &rarr; Settings &rarr; Domains &amp; Routes &rarr; Add &rarr; Custom Domain</b>, enter <code>&lt;subdomain&gt;.fnhub.app</code>. Cloudflare creates the DNS record + TLS cert (~1-2 min). <b>Skip this per-nation step</b> by setting up a wildcard once: a proxied <code>*.fnhub.app</code> DNS record + a <code>*.fnhub.app/*</code> Worker route (plan permitting) &mdash; then new subdomains resolve automatically.'],
      ['Set the auth sign-in policy (so staff can log in)', 'manual',
        'In the nation project\'s <b>Authentication &rarr; Sign In / Providers &rarr; Email</b>: keep <b>&ldquo;Allow new users to sign up&rdquo; ON</b> (the in-app Add-Staff flow creates logins via <code>signup</code>), and turn <b>&ldquo;Confirm email&rdquo; OFF</b> unless you have configured custom SMTP on the project. '
        + 'Supabase\'s built-in email is rate-limited and often does not deliver, so with Confirm-email <b>ON but no SMTP</b> a new staff member never receives the verification email and <b>cannot log in</b>. With it <b>OFF</b>, the account is active immediately and the Add-Staff success box shows the <b>default password</b> to share (<code>SHORT + FirstName + 2026!</code>). '
        + '(Auth <i>redirect URLs</i> are already set automatically during provisioning; this is a separate setting.)'],
      ['License the modules', 'manual',
        'Open the nation\'s <b>Dashboard &rarr; Overview</b> and tick which optional modules this nation may use (Finance, RFQ, Inspections, Capital Projects, …).'],
      ['Set status to Active', 'manual',
        'Only <b>active</b> nations publish to <code>nations_public</code> and resolve at <code>&lt;subdomain&gt;.fnhub.app</code>. Flip status to Active in the nation\'s <b>Dashboard &rarr; Overview</b> (Status card &mdash; Suspend/Resume live there too).'],
      ['Hand off to the nation\'s ED', 'manual',
        'The ED signs in at <code>&lt;subdomain&gt;.fnhub.app</code> and adds their own staff. Done &mdash; the nation manages itself from here.']
    ];
    var items = steps.map(function(s, i){
      return '<li style="display:flex;gap:12px;padding:11px 0;border-bottom:1px solid var(--line);align-items:flex-start;">'
        + '<span style="flex:0 0 auto;width:26px;height:26px;border-radius:50%;background:var(--accent);color:var(--ink);font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;">' + (i + 1) + '</span>'
        + '<div style="flex:1;"><div style="font-weight:700;font-size:13px;margin-bottom:3px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' + s[0] + ' ' + stepTag(s[1]) + '</div>'
        + '<div style="font-size:12px;color:var(--muted);line-height:1.55;">' + s[2] + '</div></div>'
        + '</li>';
    }).join('');
    // Body only — the Provision tab wraps this in a collapsible foldCard.
    return '<p class="sub" style="margin:2px 0 6px;"><span class="pill" style="font-size:9px;background:#dcfce7;color:#166534;">Automated</span> steps the platform already handles; <span class="pill" style="font-size:9px;background:#f4f4f0;color:#696960;">Manual</span> steps you do in Supabase, GitHub, or Cloudflare. Links open each destination.</p>'
      + '<ol style="list-style:none;margin:4px 0 0;padding:0;">' + items + '</ol>';
  }

  // Full end-to-end onboarding SOP -- the single authoritative sequence for
  // standing up a new nation, phased from platform prerequisites to go-live.
  // The detailed per-area guides stay where they're actionable (the Provision
  // tab's fold cards and each nation's Config / Email Config / SMS & Portal /
  // Email Intake tabs); this SOP is the ordered checklist that ties them
  // together. Lives on its own "Onboarding SOP" tab.
  var _sopBodyHtml = '';   // cached SOP body (intro + phases), reused by the print window
  function onboardingSopCard(){
    var _n = 0;
    // One running-numbered step: [title, 'auto'|'manual', html].
    function step(title, kind, html){
      _n += 1;
      return '<li style="display:flex;gap:12px;padding:11px 0;border-bottom:1px solid var(--line);align-items:flex-start;">'
        + '<span style="flex:0 0 auto;width:26px;height:26px;border-radius:50%;background:var(--accent);color:#fff;font-weight:800;font-size:13px;display:flex;align-items:center;justify-content:center;">' + _n + '</span>'
        + '<div style="flex:1;"><div style="font-weight:700;font-size:13px;margin-bottom:3px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' + title + ' ' + stepTag(kind) + '</div>'
        + '<div style="font-size:12px;color:var(--muted);line-height:1.55;">' + html + '</div></div>'
        + '</li>';
    }
    function phase(letter, title, sub){
      return '<div style="margin:24px 0 6px;display:flex;align-items:baseline;gap:10px;flex-wrap:wrap;border-bottom:2px solid var(--accent);padding-bottom:5px;">'
        + '<span style="font-weight:800;font-size:15px;color:var(--accent);">' + letter + '</span>'
        + '<span style="font-weight:800;font-size:14px;">' + title + '</span>'
        + (sub ? '<span style="font-size:11px;color:var(--muted);">' + sub + '</span>' : '')
        + '</div>';
    }
    function bullets(arr){
      return '<ul style="margin:6px 0 0;padding-left:18px;font-size:12px;color:var(--muted);line-height:1.6;">'
        + arr.map(function(t){ return '<li style="margin-bottom:5px;">' + t + '</li>'; }).join('') + '</ul>';
    }
    // A named optional-module block inside Phase E.
    function optBlock(title, blurb, arr){
      return '<div style="border:1px solid var(--line);border-radius:9px;padding:12px 14px;margin-top:12px;">'
        + '<div style="font-weight:800;font-size:13px;">' + title + '</div>'
        + (blurb ? '<div style="font-size:12px;color:var(--muted);margin-top:3px;">' + blurb + '</div>' : '')
        + bullets(arr) + '</div>';
    }
    var ol = '<ol style="list-style:none;margin:4px 0 0;padding:0;">';

    // --- Phase A: platform prerequisites (one-time, before the first nation) ---
    var phaseA = phase('A', 'Platform prerequisites', 'one-time, before your first nation')
      + '<p class="sub" style="margin:4px 0 0;">Do these once for the whole platform; every later nation reuses them.</p>'
      + bullets([
          'Control-plane Supabase project exists, with <code>SB_MGMT_TOKEN</code> set on the platform Edge Functions (the Provision action uses it to stand up each nation).',
          'GitHub repo secrets are configured so the ' + extLink(LINKS.gh, 'deploy workflows') + ' run (Supabase access token, the default project id).',
          'Run once in the <b>control-plane</b> SQL Editor: <code>supabase/platform/nation_support_keys.sql</code> (support-login keys) and <code>supabase/platform/support_inbox.sql</code> (aggregated Support inbox), then set <code>SUPPORT_INBOX_SECRET</code> on the platform project. Add the reseller schema (<code>supabase/platform/reseller.sql</code> + v2/v3/v4) only if you use resellers.',
          'Fill in the <b>Owner record</b> (<b>Resellers &rarr; Owner</b>) &mdash; it is the Provider on every nation agreement and the from-block on invoices.',
          '<b>Recommended wildcard</b> (skips the per-nation subdomain step): a proxied <code>*.fnhub.app</code> DNS record + a <code>*.fnhub.app/*</code> Worker route in ' + extLink(LINKS.cf, 'Cloudflare') + ', so new subdomains resolve automatically.',
          '<b>For Email Intake</b> (optional): the shared Cloudflare Email Worker <code>housing-email-intake</code> is deployed and a single <code>EMAIL_INTAKE_SECRET</code> value is chosen (reused on every nation project).'
        ]);

    // --- Phase B: register & provision ---
    var phaseB = phase('B', 'Register &amp; provision the nation', 'core') + ol
      + step('Register the nation', 'manual',
          'Fill in the <b>Add a nation</b> tab (subdomain, display name, short code). Creates the registry row and reserves <code>&lt;sub&gt;.fnhub.app</code>.')
      + step('Create its Supabase project', 'manual',
          'Stand up a fresh <b>database-per-nation</b> project at ' + extLink(LINKS.supaNew, 'Supabase &rarr; New project') + '. Copy the ref, URL, anon + service_role keys from ' + extLink(LINKS.supaApi, 'Settings &rarr; API') + '.')
      + step('Provision (schema, bucket, first ED)', 'auto',
          'In the nation\'s <b>Dashboard</b> click <b>Provision this nation</b>. Replays the bootstrap schema, creates the <code>housing-files</code> bucket, seeds the first ED, and sets the auth redirect URLs &mdash; one action. The service_role key is used once and never stored.')
      + step('Push the usage migration', 'auto',
          'Run <code>hs_data_usage</code> from the <b>Migrations</b> tab (fleet-wide) so this panel\'s usage + AI-cost column fills in.')
      + '</ol>';

    // --- Phase C: configure core services ---
    var phaseC = phase('C', 'Configure core services') + ol
      + step('Set the AI Assistant key', 'auto',
          'Open <b>Dashboard &rarr; Config &rarr; AI Assistant key</b> and paste <b>the platform owner\'s (Nation Pathways\') Anthropic key</b> &mdash; the panel writes it onto the nation project. The nation never supplies or pays for an AI key; Nation Pathways owns the account (the help chat runs on every plan; the AI add-on fee covers staff-assistant usage).')
      + step('Set up email notifications', 'auto',
          'Open <b>Dashboard &rarr; Email Config</b>: pick the provider, fill the From identity + reply-to, <b>Save changes</b>, then <b>Apply to project</b> with the provider API key. Provider-side setup (Entra app for Graph, domain verification for Resend) is in the <b>Email delivery setup</b> guide on the Provision tab.')
      + step('Deploy the Edge Functions', 'manual',
          'In ' + extLink(LINKS.gh, 'GitHub Actions') + ' run <b>&ldquo;Deploy Supabase Edge Functions&rdquo;</b> with the nation\'s <b>project ref</b> in the <code>project_ref</code> input. Pushes to <code>main</code> auto-deploy only to the default-project secret, so each nation needs this manual run per functions change. CLI: <code>supabase functions deploy --project-ref &lt;ref&gt;</code>.')
      + step('Point the subdomain at the app', 'manual',
          'Skip this if you set up the wildcard in Phase A. Otherwise in ' + extLink(LINKS.cf, 'Cloudflare') + ': <b>Workers &amp; Pages &rarr; clfn-housing-app &rarr; Settings &rarr; Domains &amp; Routes &rarr; Add &rarr; Custom Domain</b>, enter <code>&lt;sub&gt;.fnhub.app</code> (DNS + TLS in ~1-2 min).')
      + step('Set the auth sign-in policy', 'manual',
          'In the nation project\'s <b>Authentication &rarr; Providers &rarr; Email</b>: keep <b>Allow new users to sign up ON</b> (the in-app Add-Staff flow creates logins), and turn <b>Confirm email OFF</b> unless you have configured custom SMTP &mdash; otherwise a new staff member never gets the verification email and cannot log in.')
      + '</ol>';

    // --- Phase D: license, activate, hand off ---
    var phaseD = phase('D', 'License, activate &amp; hand off') + ol
      + step('License the modules', 'manual',
          'Open <b>Dashboard &rarr; Overview (Modules card)</b> and tick which optional modules this nation may use. <b>Ticking a module ON licenses AND enables it</b> &mdash; and for billable add-ons (AI Staff Assistant, SMS / Text Notifications) the explicit ON is what puts the line on the invoice.')
      + step('Set status to Active', 'manual',
          'Only <b>active</b> nations publish to <code>nations_public</code> and resolve at <code>&lt;sub&gt;.fnhub.app</code>. Flip status to Active in <b>Dashboard &rarr; Overview</b> (Status card).')
      + step('Hand off to the nation\'s ED', 'manual',
          'The ED signs in at <code>&lt;sub&gt;.fnhub.app</code> with the seeded login and adds their own staff. The nation manages itself from here.')
      + '</ol>';

    // --- Phase E: optional modules ---
    var phaseE = phase('E', 'Optional modules', 'only if the nation uses them')
      + optBlock('Email Intake (forward-to-file)', 'Staff forward an email to <code>&lt;sub&gt;@fnhub.app</code>; it lands under Operations &rarr; Email Intake.', [
          'Run the <code>email_intake</code> migration (Migrations tab, fleet).',
          'On the nation project set <code>EMAIL_INTAKE_SECRET</code> to the <b>same shared value</b> as the Cloudflare worker.',
          'Cloudflare &rarr; <b>fnhub.app</b> &rarr; Email Routing &rarr; add pattern <code>&lt;sub&gt;</code> &rarr; Send to Worker &rarr; <code>housing-email-intake</code>.',
          'App address default is <code>&lt;sub&gt;@fnhub.app</code> (Settings &rarr; Nation &rarr; Email Intake Address). Forward a test email and confirm it appears. <b>Never</b> enable Email Routing on the nation\'s own mail domain &mdash; it hijacks the MX.'
        ])
      + optBlock('SMS / Text Notifications (Twilio)', 'Staff / field / contractor notification texts via the <code>send-sms</code> function.', [
          'License + enable <b>SMS / Text Notifications</b> (Overview &rarr; Modules).',
          'Give the nation its own Twilio <b>subaccount</b> (keeps opt-out state + sender reputation isolated).',
          '<b>Dashboard &rarr; SMS &amp; Portal</b> &rarr; enter the Account SID, Auth Token, and one sender (number or Messaging Service SID) &rarr; <b>Apply to project</b>.'
        ])
      + optBlock('Contractor Portal', 'Contractors sign in at <code>&lt;sub&gt;.fnhub.app/contractor-portal.html</code> and see only their own work orders.', [
          'Run <code>20261101_contractor_portal_b1.sql</code> (and <code>20261031_sms_notifications.sql</code> for SMS) from the Migrations tab (fleet, idempotent).',
          'On the nation project: <b>Authentication &rarr; Providers &rarr; Phone</b> &rarr; enable &rarr; SMS provider <b>Twilio Verify</b> (Account SID + Auth Token + a <b>Verify Service SID</b>).',
          'License + enable <b>Contractor Portal</b>, then staff invite a contractor\'s known key-contact phone from the contractor card (only an invited phone already on the contractor\'s record can claim a login).'
        ])
      + optBlock('Platform Support login (the "Enter" button)', 'A signed-in Platform Support session on the nation app for troubleshooting (logged both sides; the ED is emailed each time).', [
          '<b>Dashboard &rarr; Config</b> &rarr; <b>Generate keypair</b> (private key stays on the control plane).',
          'Copy the <b>public</b> key into the nation project &rarr; Settings &rarr; Edge Functions &rarr; Secrets as <code>SUPPORT_LOGIN_PUBKEY</code>.',
          'Functions deploy via CI; the one-time platform table (<code>nation_support_keys.sql</code>) is from Phase A.'
        ])
      + optBlock('Aggregated Support inbox', 'Mirrors the nation\'s Help &amp; Support tickets into Dashboard &rarr; Support.', [
          'On the nation project set <code>SUPPORT_INBOX_SECRET</code> (same value as the platform) and <code>SUPPORT_INBOX_URL</code> (the platform <code>platform-ticket-intake</code> function URL). Until both are set the mirror simply no-ops.',
          'To <b>reply to reporters from the inbox</b> (View / Reply on a ticket opens a chat thread): run <code>support_replies.sql</code> on the platform project, deploy <code>send-notification</code> to the <b>platform</b> project, and set an email provider there (<code>EMAIL_PROVIDER</code> + keys &mdash; e.g. Resend from the verified <code>fnhub.app</code> domain). Without it, replying reports that email is not configured.'
        ]);

    // --- Phase F: go-live verification ---
    var phaseF = phase('F', 'Go-live verification', 'confirm before you hand over')
      + bullets([
          '<code>&lt;sub&gt;.fnhub.app</code> resolves and loads the sign-in page.',
          'The seeded ED can sign in and add a staff member.',
          'Email pipeline resolves &mdash; the nation app\'s <b>Settings &rarr; Admin &rarr; Config &rarr; Email pipeline</b> shows the provider + from-address.',
          'The licensed modules appear in the nation\'s navigation.',
          'A test application, unit, and maintenance request each save.',
          'The AI chat answers a question (if the AI add-on is licensed).',
          '(If enabled) a forwarded email appears in Email Intake, and a contractor can claim a portal login.',
          'Status is <b>Active</b> and the nation shows green on the <b>Nations</b> list.'
        ]);

    var intro = '<p class="sub" style="margin:2px 0 0;">The authoritative start-to-finish sequence. <span class="pill" style="font-size:9px;background:#dcfce7;color:#166534;">Automated</span> steps the platform handles for you; <span class="pill" style="font-size:9px;background:#f4f4f0;color:#696960;">Manual</span> steps you do in Supabase, GitHub, or Cloudflare. The detailed per-area guides live on the <b>Provision</b> tab and each nation\'s <b>Config</b> tabs; this page is the ordered checklist that ties them together.</p>';
    _sopBodyHtml = intro + phaseA + phaseB + phaseC + phaseD + phaseE + phaseF;
    return '<div class="card">'
      + '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">'
      +   '<h3 style="margin:0;">Onboarding a new nation &mdash; standard operating procedure</h3>'
      +   '<button class="btn sm ghost" type="button" data-act="print-sop">&#128424;&#65039; Print SOP</button>'
      + '</div>'
      + _sopBodyHtml
      + '</div>';
  }

  // Open the SOP in a clean, print-friendly window and fire the print dialog.
  // Self-contained styles (the popup is a blank document with none of the
  // panel's CSS), so the tokens/classes the SOP body uses are redefined here.
  window.printOnboardingSop = function(){
    if (!_sopBodyHtml) { try { onboardingSopCard(); } catch (e) {} }
    var w = window.open('', '_blank', 'width=900,height=1100');
    if (!w) return;   // popup blocked -- user can allow and retry
    var css = ':root{--accent:#2E5E4E;--muted:#555;--line:#ccc;--hair:#ccc;--accent-light:#eef3f1;--ink:#111;'
      + "--sans:'DM Sans',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,system-ui,sans-serif;}"
      + '*{box-sizing:border-box;}'
      + 'body{font-family:var(--sans);color:var(--ink);line-height:1.5;max-width:780px;margin:0 auto;padding:24px;}'
      + '.print-head{border-bottom:3px solid var(--accent);padding-bottom:9px;margin-bottom:6px;}'
      + '.print-head h1{margin:0;font-size:21px;color:var(--accent);}'
      + '.print-head .ph-sub{color:var(--muted);font-size:12px;margin-top:3px;}'
      + '.sub{color:var(--muted);font-size:12px;}'
      + '.pill{display:inline-block;border-radius:999px;padding:2px 8px;font-weight:700;}'
      + 'code{background:#f2f2ee;border:1px solid #e3e3dc;border-radius:4px;padding:0 4px;font-size:11px;font-family:ui-monospace,Menlo,Consolas,monospace;}'
      + 'a{color:#1d4ed8;text-decoration:none;}'
      + 'ol,ul{margin:4px 0;}'
      + 'li{break-inside:avoid;}'
      + '@media print{a{color:#000;}body{padding:0;max-width:none;}}';
    var head = '<div class="print-head"><h1>Onboarding a new nation &mdash; SOP</h1>'
      + '<div class="ph-sub">Nation Pathways &middot; control-plane standard operating procedure &middot; printed ' + new Date().toISOString().slice(0, 10) + '</div></div>';
    w.document.open();
    w.document.write('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Onboarding SOP &mdash; Nation Pathways</title><style>' + css + '</style></head><body>' + head + _sopBodyHtml + '</body></html>');
    w.document.close();
    // Printed from the opener (not an inline popup script, which the panel CSP
    // would block); the delay lets the fonts + layout settle first.
    setTimeout(function(){ try { w.focus(); w.print(); } catch (e) {} }, 350);
  };

  // Detailed, provider-by-provider email setup reference (Microsoft 365 / Graph
  // and Resend). Static guide -- links open each destination. The secret names
  // mirror supabase/functions/send-notification/index.ts exactly.
  function emailSetupCard(){
    function numList(items){
      return '<ol style="margin:8px 0 0;padding-left:20px;font-size:12px;color:var(--muted);line-height:1.6;">'
        + items.map(function(t){ return '<li style="margin-bottom:5px;">' + t + '</li>'; }).join('')
        + '</ol>';
    }
    // One provider block: heading + EMAIL_PROVIDER value + numbered steps + secrets line.
    function providerBlock(title, providerVal, blurb, steps, secretsLabel, secrets){
      return '<div style="border:1px solid var(--line);border-radius:9px;padding:12px 14px;margin-top:12px;">'
        + '<div style="font-weight:800;font-size:13px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' + title
        +   ' <code style="background:#f4f4f0;padding:1px 6px;border-radius:5px;">EMAIL_PROVIDER=' + providerVal + '</code></div>'
        + (blurb ? '<div style="font-size:12px;color:var(--muted);margin-top:4px;">' + blurb + '</div>' : '')
        + numList(steps)
        + '<div style="font-size:12px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line);"><b>' + secretsLabel + ':</b> ' + secrets + '</div>'
        + '</div>';
    }
    var graph = providerBlock(
      'Microsoft 365 (Graph)', 'graph',
      'For a nation that has Microsoft 365. Mail sends <b>from a real mailbox</b>, so it authenticates as internal M365 and is not phishing-flagged &mdash; best deliverability.',
      [
        'In the ' + extLink(LINKS.azure, 'Azure / Entra portal') + ' &rarr; <b>App registrations</b> &rarr; <b>New registration</b>. Name it e.g. &ldquo;&lt;Nation&gt; Housing &mdash; Notifications&rdquo;, single tenant. Create it.',
        '<b>API permissions</b> &rarr; <b>Add a permission</b> &rarr; <b>Microsoft Graph</b> &rarr; <b>Application permissions</b> &rarr; tick <code>Mail.Send</code> &rarr; Add. Then click <b>Grant admin consent</b> (a Global Admin must do this).',
        '<b>Certificates &amp; secrets</b> &rarr; <b>New client secret</b> &rarr; copy the secret <b>Value</b> immediately (not the Secret ID &mdash; the value is shown only once).',
        '<b>Overview</b> &rarr; copy the <b>Directory (tenant) ID</b> and <b>Application (client) ID</b>.',
        'Choose a licensed or shared mailbox to send <b>from</b> (e.g. <code>housing@yournation.ca</code>).',
        '<b>Hardening (recommended):</b> <code>Mail.Send</code> is tenant-wide by default &mdash; the app could send as any mailbox. Scope it to just the housing mailbox with an <b>Application Access Policy</b> (<code>New-ApplicationAccessPolicy</code> in Exchange Online PowerShell).'
      ],
      'Secrets to set',
      secretList(['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET', 'GRAPH_FROM_USER (the send-from mailbox)'])
    );
    var resend = providerBlock(
      'Resend', 'resend',
      'For a nation <b>without</b> Microsoft 365. Sends from your own verified domain over an email service. The platform domain <code>fnhub.app</code> is already verified, so a nation can send from <code>&lt;nation&gt;@fnhub.app</code> with no new domain work.',
      [
        'At ' + extLink(LINKS.resend, 'Resend &rarr; Domains') + ' &rarr; <b>Add Domain</b>, enter the sending domain (e.g. <code>mail.yournation.ca</code>). Skip this if sending from the already-verified <code>fnhub.app</code>.',
        'Add the DNS records Resend shows (<b>SPF</b>, <b>DKIM</b>, and the return-path record) at your DNS host &mdash; on Cloudflare the <b>Auto configure</b> button adds them for you &mdash; then wait for <b>Verified</b>. Add a <code>_dmarc</code> TXT record too (Auto-configure does not).',
        '<b>API Keys</b> &rarr; <b>Create API Key</b> with sending access &rarr; copy it.',
        'Pick a FROM address <b>on the verified domain</b> and the nation\'s display name, then enter it all in the nation\'s <b>Dashboard &rarr; Email Config</b> and click <b>Apply to project</b> (paste the API key there) &mdash; the panel writes the secrets for you.'
      ],
      'Secrets it sets',
      secretList(['EMAIL_PROVIDER', 'RESEND_API_KEY', 'EMAIL_FROM (a from-address on the verified domain)', 'EMAIL_FROM_NAME (the nation\'s display name)', 'EMAIL_REPLY_TO'])
    );
    var shared = '<div style="margin-top:14px;padding:11px 13px;background:var(--accent-light);border:1px solid var(--hair);border-radius:9px;font-size:12px;line-height:1.6;">'
      + '<div style="font-weight:800;margin-bottom:4px;">For either provider</div>'
      + '<div>&bull; Day-to-day config lives in the nation\'s <b>Dashboard &rarr; Email Config</b> tab: provider + From identity + reply-to, saved to the registry (the app reads it at boot) and applied to the project\'s secrets with <b>Apply to project</b>. The Supabase dashboard is only needed for the <code>GRAPH_*</code> credentials.</div>'
      + '<div>&bull; <code>EMAIL_PROVIDER</code> defaults to <code>graph</code> if unset; the function only honours a provider whose keys are actually configured.</div>'
      + '<div>&bull; <b>SendGrid</b> is also supported (<code>EMAIL_PROVIDER=sendgrid</code>) with <code>SENDGRID_API_KEY</code> + <code>EMAIL_FROM</code> + <code>EMAIL_FROM_NAME</code> &mdash; same Apply-to-project flow.</div>'
      + '<div>&bull; New/changed secrets are picked up automatically within about a minute &mdash; no redeploy needed.</div>'
      + '<div>&bull; Verify it: the nation app\'s <b>Settings &rarr; Admin &rarr; Config &rarr; Email pipeline</b> shows the resolved provider + from-address (read-only) for that nation.</div>'
      + '</div>';
    // Body only — the Provision tab wraps this in a collapsible foldCard.
    return '<p class="sub" style="margin:2px 0 4px;">Each nation sends its own workflow email through the <code>send-notification</code> Edge Function on <b>that nation\'s Supabase project</b>. Pick <b>one</b> provider per nation. This guide covers the <b>provider-side</b> setup; the per-nation config + secrets are applied from the nation\'s <b>Dashboard &rarr; Email Config</b> tab.</p>'
      + graph + resend + shared;
  }
  // Render a set of secret names as inline code chips.
  function secretList(names){
    return names.map(function(n){
      var parts = n.split(' ('); var code = parts[0];
      var tail = parts.length > 1 ? ' <span style="color:var(--muted);">(' + parts[1] : '';
      return '<code>' + code + '</code>' + tail;
    }).join(', &nbsp;');
  }

  // Setup reference for the per-nation support-login ("Enter") feature. Static
  // guide -- never renders the actual secret VALUE (secrets stay in Supabase).
  function supportLoginSetupCard(){
    function numList(items){
      return '<ol style="margin:8px 0 0;padding-left:20px;font-size:12px;color:var(--muted);line-height:1.6;">'
        + items.map(function(t){ return '<li style="margin-bottom:5px;">' + t + '</li>'; }).join('')
        + '</ol>';
    }
    // Body only — the Provision tab wraps this in a collapsible foldCard.
    return '<p class="sub" style="margin:2px 0 6px;">The <b>Enter as Platform Support</b> button (in a nation\'s <b>Dashboard &rarr; Overview &rarr; Access</b> card) opens a signed-in <b>Platform Support</b> session on that nation\'s app for troubleshooting &mdash; full access, logged on both sides, refusable by the nation, and the nation\'s ED is emailed each time. Each nation has its <b>own signing key</b>: the private key stays on the control plane; the nation holds only its <b>public</b> key (useless if stolen), so there is <b>no shared secret</b>.</p>'
      + '<div style="border:1px solid var(--line);border-radius:9px;padding:12px 14px;margin-top:10px;">'
      +   '<div style="font-weight:800;font-size:13px;">Per-nation setup (once each)</div>'
      +   numList([
              'Open the nation in <b>Dashboard &rarr; Config</b> and click <b>Generate keypair</b> under &ldquo;Support login key.&rdquo; The private key is stored here; the public key is shown (and locked).',
              'Copy that <b>public key</b> into the nation project &rarr; ' + extLink(LINKS.supaFns, 'Settings &rarr; Edge Functions &rarr; Secrets') + ' as <code>SUPPORT_LOGIN_PUBKEY</code>.',
              'Deploy the functions (CI does this on push to <code>main</code>): <code>enter-nation</code> + <code>gen-support-key</code> to the platform project, and <code>support-login</code> to <b>each</b> nation project (deployed with <code>--no-verify-jwt</code>; the nation-functions workflow targets one project at a time via its <code>project_ref</code> input).',
              'Auth redirect URLs are set <b>automatically during provisioning</b> now (Site URL + <code>https://&lt;subdomain&gt;.fnhub.app/**</code>). For a nation provisioned <i>before</i> this, re-run provisioning once (Dashboard &rarr; Config &rarr; Re-run provisioning) or set them by hand in the nation project\'s Auth settings &mdash; otherwise the magic link redirects to <code>localhost</code>.',
              '(One-time, platform DB) run <code>supabase/platform/nation_support_keys.sql</code> in the platform SQL Editor so the keys have somewhere to live.'
            ])
      +   '<div style="font-size:12px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line);">No shared secret to manage. Only <code>SUPPORT_LOGIN_PUBKEY</code> (a <b>public</b> key) sits on the nation. Rotate anytime from the Config tab &mdash; it locks the old key until you re-copy the new public key.</div>'
      + '</div>'
      + '<div style="margin-top:12px;padding:11px 13px;background:var(--accent-light);border:1px solid var(--hair);border-radius:9px;font-size:12px;line-height:1.6;">'
      +   '<div style="font-weight:800;margin-bottom:4px;">Good to know</div>'
      +   '<div>&bull; <code>enter-nation</code> signs a 2-minute token with the nation\'s private key; the nation verifies it with its public key. A stolen public key can\'t forge a login, and there is no secret that, if leaked, exposes every nation.</div>'
      +   '<div>&bull; The nation\'s <b>ED is emailed</b> on every entry, via that nation\'s own email provider (skipped only if the nation hasn\'t set up email &mdash; the entry is still audited).</div>'
      +   '<div>&bull; A nation can <b>refuse</b> support login: their ED toggles <b>Settings &rarr; Admin &rarr; Config &rarr; Platform Support Access</b> off. Then Enter returns &ldquo;support login is turned off.&rdquo;</div>'
      +   '<div>&bull; Every entry is audited: <code>entered_nation</code> (control plane) + <code>support_session_started</code> (the nation\'s Audit Log). Access is a full super_user session that lapses the same day.</div>'
      + '</div>';
  }

  // Setup reference for the aggregated Support inbox (Dashboard -> Support).
  // Static guide -- the secret VALUE is chosen by the operator and lives only in
  // Supabase Edge Function secrets, never here.
  function supportInboxSetupCard(){
    function numList(items){
      return '<ol style="margin:8px 0 0;padding-left:20px;font-size:12px;color:var(--muted);line-height:1.6;">'
        + items.map(function(t){ return '<li style="margin-bottom:5px;">' + t + '</li>'; }).join('')
        + '</ol>';
    }
    var platFns = 'https://' + esc(_refFromUrl(window.PLATFORM_SUPABASE_URL || '') || '&lt;platform-ref&gt;') + '.functions.supabase.co/platform-ticket-intake';
    return '<p class="sub" style="margin:2px 0 6px;">When a staff member, community member, or contractor files a Help &amp; Support request on any nation, a <b>light copy</b> (no attachments or chat transcript) is mirrored into the control-plane <code>platform_support_tickets</code> table so you see one cross-nation worklist here under <b>Dashboard &rarr; Support</b>. Each nation\'s <code>support-forward</code> function pushes to the platform <code>platform-ticket-intake</code> function, authenticated by a <b>shared inbox secret</b>.</p>'
      + '<div style="border:1px solid var(--line);border-radius:9px;padding:12px 14px;margin-top:10px;">'
      +   '<div style="font-weight:800;font-size:13px;">One-time platform setup</div>'
      +   numList([
              'Run <code>supabase/platform/support_inbox.sql</code> in the <b>platform</b> SQL Editor (creates <code>platform_support_tickets</code>, super-admin RLS).',
              'Pick a strong random <b>inbox secret</b> (e.g. a 32+ char token). On the <b>platform</b> project &rarr; Edge Functions &rarr; Secrets set <code>SUPPORT_INBOX_SECRET</code> to it. (<code>platform-ticket-intake</code> deploys automatically from <code>main</code>, JWT verify OFF.)',
              '<b>To reply to reporters from this inbox</b> (<b>View / Reply</b> on each ticket opens a chat thread): run <code>supabase/platform/support_replies.sql</code> on the platform project (adds the reply thread), deploy the <code>send-notification</code> function to the <b>platform</b> project, and set an email provider in its Edge Function secrets (<code>EMAIL_PROVIDER</code> + keys &mdash; e.g. <code>resend</code> from the already-verified <code>fnhub.app</code> domain). Optional &mdash; triage works without it. Replies are platform-side only; they do not touch the nation\'s own copy.'
            ])
      +   '<div style="font-weight:800;font-size:13px;margin-top:12px;">Per-nation setup (once each)</div>'
      +   numList([
              'On the <b>nation</b> project &rarr; ' + extLink(LINKS.supaFns, 'Settings &rarr; Edge Functions &rarr; Secrets') + ' set <code>SUPPORT_INBOX_SECRET</code> to the <b>same</b> value as the platform, and <code>SUPPORT_INBOX_URL</code> to <code>' + platFns + '</code>.',
              '<code>support-forward</code> deploys to each nation automatically on push to <code>main</code> (JWT verify ON). Nothing else to deploy by hand.'
            ])
      +   '<div style="font-size:12px;margin-top:8px;padding-top:8px;border-top:1px dashed var(--line);">Until a nation\'s two secrets are set, its tickets simply stay on that nation (its own Support page + landing worklist) and don\'t appear here &mdash; the widget\'s mirror call just no-ops. No data is ever lost.</div>'
      + '</div>'
      + '<div style="margin-top:12px;padding:11px 13px;background:var(--accent-light);border:1px solid var(--hair);border-radius:9px;font-size:12px;line-height:1.6;">'
      +   '<div style="font-weight:800;margin-bottom:4px;">Good to know</div>'
      +   '<div>&bull; Triage here (New &rarr; In progress &rarr; Resolved) is <b>platform-side only</b> and is never pushed back to the nation\'s own ticket.</div>'
      +   '<div>&bull; Screenshots stay on the nation (they are not mirrored); the count is shown so you know to open the nation\'s Support page if you need them.</div>'
      +   '<div>&bull; The mirror re-reads the ticket server-side, so only genuinely-filed tickets reach this inbox; a re-send updates content without resetting your triage state.</div>'
      + '</div>';
  }

  // Fleet migrations: apply one schema update to many nation projects at once
  // (via the run-nation-migration control-plane function). Avoids pasting a
  // migration into every nation's SQL editor by hand.
  function migrationsCard(nations){
    var provisioned = (nations || []).filter(function(n){ return n.supabase_url; });
    var checks = provisioned.map(function(n){
      var active = n.status === 'active';
      return '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;margin:0 14px 6px 0;font-size:12px;">'
        + '<input type="checkbox" class="fm-nation" value="' + esc(n.subdomain) + '"' + (active ? ' checked' : '') + ' style="width:auto;"/> '
        + esc(n.subdomain) + (active ? '' : ' <span style="color:var(--muted);">(' + esc(n.status) + ')</span>') + '</label>';
    }).join('') || '<span class="sub">No provisioned nations yet.</span>';
    return '<div class="card"><h3>Fleet migrations</h3>'
      + '<p class="sub" style="margin:2px 0 8px;">Apply one schema update to many nation projects at once. Give a <b>migration filename</b> from <code>supabase/migrations/</code> (fetched from the repo) OR paste raw SQL. Migrations must be <b>idempotent</b> (<code>create ... if not exists</code>, add-column-if-not-exists) so a re-run is safe. Uses the Management API + <code>SB_MGMT_TOKEN</code>; every run is recorded so already-applied nations are skipped.</p>'
      + '<label>Migration filename (under supabase/migrations/)</label>'
      + '<input id="fm-file" placeholder="20260819_labels_module.sql"/>'
      + '<label style="margin-top:8px;">…or paste raw SQL (leave the filename blank)</label>'
      + '<textarea id="fm-sql" rows="5" placeholder="alter table public.housing_units add column if not exists ..." style="width:100%;font-family:ui-monospace,Menlo,monospace;font-size:12px;padding:8px;border:1px solid var(--line);border-radius:8px;resize:vertical;box-sizing:border-box;"></textarea>'
      + '<label style="margin-top:8px;">Label for pasted SQL (ledger name; optional)</label>'
      + '<input id="fm-label" placeholder="e.g. add_unit_flag_2026_08"/>'
      + '<div style="margin-top:10px;font-size:12px;font-weight:700;color:var(--muted);">Target nations</div>'
      + '<div style="margin:6px 0 10px;">' + checks + '</div>'
      + '<label style="display:inline-flex;align-items:center;gap:8px;font-weight:600;font-size:12px;"><input type="checkbox" id="fm-force" style="width:auto;"/> Force re-run where already applied</label>'
      + '<label style="display:flex;align-items:flex-start;gap:8px;font-weight:600;font-size:12px;margin-top:8px;"><input type="checkbox" id="fm-platform" style="width:auto;margin-top:2px;"/> <span>Run on the <b>platform (control-plane)</b> project instead of nations &mdash; for SQL from <code>supabase/platform/</code> that touches <code>nations</code>, <code>nation_usage</code>, billing or reseller tables. Nation targets are ignored; pasted SQL only.</span></label>'
      + '<div class="msg" id="fm-msg"></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">'
      +   '<button class="btn ghost" type="button" data-act="fleet-dry">Dry run (preview)</button>'
      +   '<button class="btn" type="button" data-act="fleet-apply">Apply to selected</button>'
      + '</div>'
      + '<div id="fm-results" style="margin-top:12px;"></div>'
      + '</div>';
  }
  function _fmSelectedTargets(){
    var out = [];
    Array.prototype.forEach.call(document.querySelectorAll('.fm-nation'), function(c){ if (c.checked) out.push(c.value); });
    return out;
  }
  window.runFleetMigration = async function(dryRun){
    var file  = ((document.getElementById('fm-file')  || {}).value || '').trim();
    // Be forgiving about pasted paths: the server accepts a bare filename only
    // (its safe-name check rejects slashes with bad_migration_name), but the
    // natural thing to paste is "supabase/migrations/<file>.sql" - strip any
    // leading path and reflect the cleaned value back into the field.
    if (file.indexOf('/') >= 0 || file.indexOf('\\') >= 0){
      file = file.split(/[\\/]/).pop();
      var _fEl = document.getElementById('fm-file'); if (_fEl) _fEl.value = file;
    }
    var sql   = ((document.getElementById('fm-sql')   || {}).value || '');
    var label = ((document.getElementById('fm-label') || {}).value || '').trim();
    var force = !!(document.getElementById('fm-force') || {}).checked;
    var platform = !!(document.getElementById('fm-platform') || {}).checked;
    var targets = _fmSelectedTargets();
    if (!file && !sql.trim()){ setMsg('fm-msg', 'Enter a migration filename or paste SQL.'); return; }
    if (platform && file){ setMsg('fm-msg', 'Platform mode runs pasted SQL only - supabase/migrations/ files are nation schema. Paste the platform SQL into the box instead.'); return; }
    // Guard against the classic wrong-target mistake: control-plane SQL sent
    // to nation projects always fails with "relation ... does not exist".
    var PLATFORM_TABLES = /\b(?:public\.)?(nations|nations_public|nation_usage|nation_billing|nation_invoices|nation_migrations|nation_support_keys|platform_audit|platform_owner|platform_support_tickets|super_admins|reseller_\w+)\b/i;
    if (!platform && sql && PLATFORM_TABLES.test(sql)){
      var m = PLATFORM_TABLES.exec(sql);
      setMsg('fm-msg', 'This SQL references the control-plane table "' + (m && m[1]) + '", which does not exist on nation projects. Tick "Run on the platform (control-plane) project" above and run it again.');
      return;
    }
    if (!platform && !targets.length){ setMsg('fm-msg', 'Select at least one target nation.'); return; }
    setMsg('fm-msg', dryRun ? 'Previewing...' : 'Applying...', 'ok');
    // Clear the previous run's results table so a failed attempt can't sit
    // above a stale success table (or vice versa) — message and table always
    // describe the SAME run.
    var _resEl = document.getElementById('fm-results'); if (_resEl) _resEl.innerHTML = '';
    var payload = { targets: targets, dryRun: !!dryRun, force: force };
    if (platform){ payload.platform = true; payload.targets = []; }
    if (file) payload.migration = file; else { payload.sql = sql; if (label) payload.label = label; }
    var r;
    try {
      r = await afetch(PBASE + '/functions/v1/run-nation-migration', {
        method: 'POST', headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (e){ setMsg('fm-msg', 'Network error: ' + String(e).slice(0, 120)); return; }
    var d = await r.json().catch(function(){ return {}; });
    if (!r.ok){ setMsg('fm-msg', 'Failed: ' + (d.message || d.error || ('HTTP ' + r.status))); return; }
    setMsg('fm-msg', (dryRun ? 'Preview' : 'Done') + ' — ' + esc(d.migration) + ' (' + d.count + ' nation(s))', 'ok');
    var rows = (d.results || []).map(function(x){
      var color = x.status === 'applied' ? '#166534' : x.status === 'failed' ? 'var(--danger)' : x.status === 'would_run' ? '#1d4ed8' : 'var(--muted)';
      return '<tr><td><b>' + esc(x.subdomain) + '</b></td><td style="color:' + color + ';font-weight:700;">' + esc(x.status) + '</td>'
        + '<td style="font-size:12px;color:var(--muted);">' + esc(x.detail || '') + '</td></tr>';
    }).join('');
    document.getElementById('fm-results').innerHTML =
      '<table><thead><tr><th>Nation</th><th>Result</th><th>Detail</th></tr></thead><tbody>' + rows + '</tbody></table>';
  };

  function addNationCard(){
    var modChecks = MODULES.map(function(m){
      return '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;margin:0 12px 6px 0;"><input type="checkbox" class="an-mod" value="' + m[0] + '" style="width:auto;" checked/> ' + m[1] + '</label>';
    }).join('');
    return '<div class="card"><h3>Add a nation (registry)</h3>'
      + '<p class="sub" style="margin:2px 0 4px;">Registers a nation so <code>&lt;subdomain&gt;.fnhub.app</code> resolves. Point it at that nation\'s Supabase project. (Full auto-provisioning arrives in a later phase.)</p>'
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">'
      +   '<div><label>Subdomain</label><input id="an-sub" placeholder="listuguj"/></div>'
      +   '<div><label>Short code</label><input id="an-short" placeholder="LMG"/></div>'
      + '</div>'
      + '<label>Display name</label><input id="an-name" placeholder="Listuguj Mi\'gmaq Government"/>'
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">'
      +   '<div><label>Supabase URL</label><input id="an-url" placeholder="https://xxxx.supabase.co"/></div>'
      +   '<div><label>Supabase anon key</label><input id="an-anon" placeholder="eyJ… (publishable)"/></div>'
      + '</div>'
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">'
      +   '<div><label>Staff email domain</label><input id="an-domain" placeholder="listuguj.ca"/></div>'
      +   '<div><label>Primary color</label><input id="an-color" placeholder="#2e5e4e"/></div>'
      + '</div>'
      + '<label>Licensed modules</label><div style="margin-top:2px;">' + modChecks + '</div>'
      + '<div class="msg" id="an-msg"></div>'
      + '<button class="btn" id="an-btn" type="button">Add nation</button></div>';
  }

  function adminsCard(admins, meEmail){
    var rows = admins.map(function(a, i){
      var em = String(a.email||'');
      var isMe = em.toLowerCase() === meEmail;
      return '<tr>'
        + '<td><div class="std-id"><div class="std-id-av' + (i % 2 ? ' alt' : '') + '">' + esc((em[0]||'?')) + '</div>'
        +   '<div><div class="std-id-main">' + esc(em) + (isMe ? ' <span style="color:var(--muted);font-size:11px;font-weight:600;">(you)</span>' : '') + '</div>'
        +   '<div class="std-id-sub">added by ' + esc(a.added_by || '—') + '</div></div></div></td>'
        + '<td class="std-rowend">' + (isMe ? '' : '<button class="btn sm danger" data-act="rm-admin" data-email="' + esc(em) + '">Remove</button>') + '</td></tr>';
    }).join('');
    return '<div class="std-sec-h">Platform administrators</div>'
      + '<div class="std-table-card"><div class="std-scroll"><table class="std-table">'
      +   '<thead><tr><th>Administrator</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div></div>'
      + '<div class="card" style="margin-top:16px;"><h3>Add administrator</h3>'
      + '<div style="display:flex;gap:8px;margin-top:4px;align-items:flex-end;flex-wrap:wrap;">'
      +   '<div style="flex:1;min-width:200px;"><label>Email address</label><input id="adm-email" type="email" placeholder="name@example.com"/></div>'
      +   '<button class="btn sm" type="button" data-act="add-admin">Add</button>'
      + '</div><div class="msg" id="adm-msg"></div></div>'
      + '<div class="card"><h3>Two-factor authentication</h3>'
      +   '<p class="sub" style="margin:2px 0 10px;">Every administrator must verify a 6-digit authenticator code at sign-in, in addition to the email link. It is set up automatically the first time you sign in.</p>'
      +   '<button class="btn sm ghost" type="button" data-act="mfa-reset">Reset my authenticator</button>'
      +   '<p class="sub" style="margin:8px 0 0;font-size:11px;">Switching phones? Reset here, then sign out and back in to scan a new code. Locked out with no device? The platform owner removes your factor in Supabase (Authentication &rarr; Users).</p>'
      + '</div>'
      + '<div class="card"><h3>Password sign-in</h3>'
      +   '<p class="sub" style="margin:2px 0 10px;">Set a password to sign in instantly without waiting for an email link &mdash; handy on your phone. You&rsquo;ll still enter your 6-digit authenticator code, and the email link keeps working too.</p>'
      +   '<button class="btn sm ghost" type="button" data-act="set-pw">Set / change my password</button>'
      + '</div>';
  }

  // ---- Actions ---------------------------------------------------------------
  function wireAddNation(){
    var btn = document.getElementById('an-btn'); if (!btn) return;
    btn.addEventListener('click', async function(){
      var get = function(id){ return (document.getElementById(id)||{}).value || ''; };
      var sub = get('an-sub').trim().toLowerCase().replace(/[^a-z0-9-]/g,'');
      var name = get('an-name').trim(), short = get('an-short').trim();
      if (!sub || !name || !short){ setMsg('an-msg','Subdomain, display name, and short code are required.'); return; }
      var mods = {};
      Array.prototype.forEach.call(document.querySelectorAll('.an-mod'), function(c){ mods[c.value] = c.checked; });
      var row = {
        subdomain: sub, display_name: name, short: short,
        supabase_url: get('an-url').trim() || null, supabase_anon: get('an-anon').trim() || null,
        email_domain: get('an-domain').trim() || null, primary_color: get('an-color').trim() || null,
        modules_licensed: mods,
        status: (get('an-url').trim() ? 'active' : 'provisioning'),
        provisioned_by: jwtEmail()
      };
      btn.disabled = true; btn.textContent = 'Adding…';
      var r = await api('POST', '/nations', row, 'return=minimal');
      if (r.ok){ await audit('nation_added', sub, name); showDashboard(); }
      else { var t = await r.text(); setMsg('an-msg', /duplicate|unique/i.test(t) ? 'That subdomain is already registered.' : 'Could not add: ' + t); btn.disabled=false; btn.textContent='Add nation'; }
    });
  }

  window.adminSetStatus = async function(id, status){
    var r = await api('PATCH', '/nations?id=eq.' + encodeURIComponent(id), { status: status, updated_at: new Date().toISOString() }, 'return=minimal');
    if (r.ok){ await audit('nation_' + status, id, ''); showDashboard(); }
  };
  window.adminAdd = async function(){
    var em = ((document.getElementById('adm-email')||{}).value || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(em)){ setMsg('adm-msg','Enter a valid email.'); return; }
    var r = await api('POST', '/super_admins', { email: em, added_by: jwtEmail() }, 'return=minimal');
    if (r.ok){ await audit('admin_added', em, ''); showDashboard(); }
    else { var t = await r.text(); setMsg('adm-msg', /duplicate|unique/i.test(t) ? 'Already an administrator.' : 'Could not add: ' + t); }
  };
  window.adminRemove = async function(email){
    var r = await api('DELETE', '/super_admins?email=eq.' + encodeURIComponent(email), null, 'return=minimal');
    if (r.ok){ await audit('admin_removed', email, ''); showDashboard(); }
  };
  async function audit(action, target, detail){
    try { await api('POST', '/platform_audit', { actor: jwtEmail(), action: action, target: String(target||''), detail: String(detail||'') }, 'return=minimal'); } catch(e){}
  }

  window.adminLogout = function(){
    try { fetch(AUTH + '/logout', { method:'POST', headers:{ apikey:ANON, Authorization:'Bearer '+getAT() } }); } catch(e){}
    clearSession(); document.getElementById('btn_out').style.display = 'none'; showLogin();
  };

  // ---- Per-nation setup checklists (persisted) --------------------------------
  // State: nations.setup_checklist jsonb { "<key>": {done,by,at} }. Rendered by
  // _chkRow(); a tick PATCHes the registry so any admin sees done/outstanding.
  // Requires the platform SQL (run via Migrations -> platform mode):
  //   alter table public.nations add column if not exists setup_checklist jsonb;
  var CHK_SECTIONS = {
    setup:  ['ns_register','ns_project','ns_provision','ns_ai_key','ns_email','ns_functions','ns_subdomain','ns_auth','ns_modules','ns_active','ns_handoff'],
    intake: ['ei_table','ei_function','ei_secret','ei_routing','ei_address','ei_test'],
    portal: ['cp_tables','cp_functions','cp_phone_auth','cp_license','cp_invite']
  };
  window._nicSetupState = {}; window._nicSetupSub = '';
  function _chkDone(key){ var s = window._nicSetupState[key]; return !!(s && s.done); }
  function _chkRow(key, title, bodyHtml){
    var done = _chkDone(key);
    var st = window._nicSetupState[key] || {};
    var meta = done ? ' <span style="font-size:11px;color:var(--ok);font-weight:600;">&#10003; ' + esc(String(st.by || '').split('@')[0] || 'done') + (st.at ? ' &middot; ' + esc(timeAgo(st.at)) : '') + '</span>' : '';
    return '<li style="display:flex;gap:10px;padding:9px 0;border-bottom:1px solid var(--line);align-items:flex-start;">'
      + '<input type="checkbox" data-act="setup-check" data-key="' + esc(key) + '"' + (done ? ' checked' : '') + ' style="width:auto;margin-top:3px;flex-shrink:0;cursor:pointer;"/>'
      + '<div style="flex:1;" id="chk_body_' + esc(key) + '" class="' + (done ? 'chk-done' : '') + '">'
      +   '<div class="chk-title" style="font-weight:700;font-size:13px;">' + title + '<span id="chk_meta_' + esc(key) + '">' + meta + '</span></div>'
      +   (bodyHtml ? '<div style="font-size:12px;color:var(--muted);line-height:1.55;">' + bodyHtml + '</div>' : '')
      + '</div></li>';
  }
  function _chkProgress(section){
    var keys = CHK_SECTIONS[section] || [];
    var done = 0; keys.forEach(function(k){ if (_chkDone(k)) done++; });
    return done + '/' + keys.length;
  }
  function _chkAllProgress(){
    var done = 0, total = 0;
    Object.keys(CHK_SECTIONS).forEach(function(sec){ CHK_SECTIONS[sec].forEach(function(k){ total++; if (_chkDone(k)) done++; }); });
    return done + ' of ' + total + ' steps done';
  }
  function _chkRefreshBadges(){
    Object.keys(CHK_SECTIONS).forEach(function(sec){
      var b = document.getElementById('chk_prog_' + sec); if (b) b.textContent = _chkProgress(sec);
    });
    var ov = document.getElementById('chk_prog_all'); if (ov) ov.textContent = _chkAllProgress();
  }
  window.toggleSetupCheck = async function(el){
    var key = el.getAttribute('data-key'); if (!key || !window._nicSetupSub) return;
    var on = !!el.checked;
    var st = window._nicSetupState;
    var prev = st[key];
    if (on) st[key] = { done: true, by: jwtEmail(), at: new Date().toISOString() };
    else delete st[key];
    var body = document.getElementById('chk_body_' + key); if (body) body.className = on ? 'chk-done' : '';
    var meta = document.getElementById('chk_meta_' + key);
    if (meta) meta.innerHTML = on ? ' <span style="font-size:11px;color:var(--ok);font-weight:600;">&#10003; ' + esc(jwtEmail().split('@')[0] || 'done') + ' &middot; just now</span>' : '';
    _chkRefreshBadges();
    try {
      var r = await api('PATCH', '/nations?subdomain=eq.' + encodeURIComponent(window._nicSetupSub),
        { setup_checklist: st, updated_at: new Date().toISOString() }, 'return=minimal');
      if (!r.ok){
        var t = await r.text().catch(function(){ return ''; });
        // revert
        if (prev) st[key] = prev; else delete st[key];
        el.checked = !on; if (body) body.className = el.checked ? 'chk-done' : ''; _chkRefreshBadges();
        var hint = /setup_checklist/.test(t) ? ' Run the platform SQL first (Migrations -> platform mode): alter table public.nations add column if not exists setup_checklist jsonb;' : '';
        dlgAlert('Could not save the checklist: ' + String(t).slice(0, 160) + hint, { title: 'Checklist not saved' });
        return;
      }
      await audit('nation_setup_check', window._nicSetupSub, key + (on ? ' done' : ' reopened'));
    } catch (e) {
      if (prev) st[key] = prev; else delete st[key];
      el.checked = !on; if (body) body.className = el.checked ? 'chk-done' : ''; _chkRefreshBadges();
      dlgAlert('Network error saving the checklist: ' + String(e).slice(0, 120), { title: 'Checklist not saved' });
    }
  };

  // ---- Configure a nation (P3) -----------------------------------------------
  window.adminHome = function(){ showDashboard(); };

  window.configureNation = async function(id){
    var n = _nations.filter(function(x){ return String(x.id) === String(id); })[0];
    if (!n){
      var r = await api('GET', '/nations?select=*&id=eq.' + encodeURIComponent(id));
      var a = r.ok ? await r.json().catch(function(){return[];}) : [];
      n = a[0];
      // Cache it: _nations is cold on a deep link or after a reload, and
      // showProvision(id) reads this array to prefill. Without this the wizard
      // would open blank with an EDITABLE subdomain and could mint a duplicate
      // registry row instead of updating this one.
      if (n) _nations = _nations.filter(function(x){ return String(x.id) !== String(n.id); }).concat([n]);
    }
    if (!n){ showDashboard(); return; }
    // Per-nation setup-checklist state (nations.setup_checklist jsonb) must be
    // loaded BEFORE configureView builds the checkbox rows.
    window._nicSetupState = (n.setup_checklist && typeof n.setup_checklist === 'object') ? n.setup_checklist : {};
    window._nicSetupSub = String(n.subdomain || '').toLowerCase();
    document.getElementById('btn_out').style.display = '';
    app.className = 'dash';   // keep the left rail visible on the nation detail
    _view = 'detail';
    app.innerHTML = dashShell(configureView(n), 'nations');
    renderNationDocsCard(n.subdomain);
    wireDocFileInput();
    wireLogoUpload();
    renderNationNotes(n.subdomain);
    renderNationInvoices(n.subdomain);
    window.invAddLine();          // seed one empty invoice line
    renderNationProjects(n.subdomain);   // chains renderNationTime once projects load
    renderNationBilling(n.subdomain);
    _wireSubHomes(n.subdomain);   // populate "Homes managed" from the reported count
    renderSupportKey(n.subdomain);
    loadNicSummary(n.subdomain);
    renderNationModuleEnablement(n.subdomain, n.id, n.supabase_url, n.modules_licensed);
    renderNationAiLimit(n.subdomain, n.supabase_url);
    renderNationSmsStatus(n.subdomain, n.supabase_url);
    if (typeof window.renderNationSeller === 'function') window.renderNationSeller(n);   // Overview -> Sold by (reseller.js)
  };

  function configureView(n){
    var g2 = 'display:grid;grid-template-columns:1fr 1fr;gap:10px;';
    var mods = n.modules_licensed || {};
    // Modules are managed by a single ON/OFF toggle per module (see
    // renderNationModuleEnablement, filled asynchronously): ON licenses AND
    // enables; OFF disables but keeps the module licensed. Licensing therefore
    // moves to that live toggle, so saveNationConfig no longer writes
    // modules_licensed. The toggles render async; a failed fetch just shows an
    // error and no toggles, so nothing can be written by accident.
    var stOpt = function(v,l){ return '<option value="' + v + '"' + (String(n.status||'provisioning') === v ? ' selected' : '') + '>' + l + '</option>'; };
    var curOb = ONBOARDING_NORM(n.onboarding_status);
    var obOpt = function(v,l){ return '<option value="' + v + '"' + (curOb === v ? ' selected' : '') + '>' + l + '</option>'; };
    var tab = function(k, l, active){ return '<button class="nic-tab' + (active ? ' active' : '') + '" type="button" data-act="nic-tab" data-tab="' + k + '">' + l + '</button>'; };
    var panel = function(k, html, active){ return '<div class="nic-panel' + (active ? ' active' : '') + '" data-panel="' + k + '">' + html + '</div>'; };

    // Panel content (existing card markup, regrouped under tabs).
    // Access + status actions live here (moved off the nations-list rows,
    // which now carry only the Dashboard button).
    var nUrl = 'https://' + esc(n.subdomain) + '.fnhub.app';
    var pSetupCard =
        '<div class="card"><h3>Setup checklist <span id="chk_prog_all" style="font-size:12px;font-weight:600;color:var(--muted);margin-left:8px;">' + _chkAllProgress() + '</span></h3>'
      +   '<p class="sub" style="margin:2px 0 4px;">Tick each step as it is completed for <b>this nation</b> &mdash; saved to the registry, so every admin sees what is done and what is outstanding. The full how-to for each step lives on the <b>Provision</b> page guides; the Email Intake and Contractor Portal steps also appear (with their details) on those tabs.</p>'
      +   '<div style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.6px;margin-top:10px;">Nation setup <span id="chk_prog_setup" style="font-weight:600;text-transform:none;letter-spacing:0;">' + _chkProgress('setup') + '</span></div>'
      +   '<ol style="list-style:none;margin:2px 0 0;padding:0;">'
      +     _chkRow('ns_register',  'Register the nation', '')
      +     _chkRow('ns_project',   'Create its Supabase project', '')
      +     _chkRow('ns_provision', 'Provision (schema, bucket, first ED)', '')
      +     _chkRow('ns_ai_key',    'Set the AI Assistant key', '')
      +     _chkRow('ns_email',     'Set up email notifications', '')
      +     _chkRow('ns_functions', 'Deploy the Edge Functions to the project', '')
      +     _chkRow('ns_subdomain', 'Point the subdomain at the app (Cloudflare)', '')
      +     _chkRow('ns_auth',      'Set the auth sign-in policy', '')
      +     _chkRow('ns_modules',   'License the modules', '')
      +     _chkRow('ns_active',    'Set status to Active', '')
      +     _chkRow('ns_handoff',   'Hand off to the nation\'s ED', '')
      +   '</ol>'
      +   '<div style="font-size:12px;color:var(--muted);margin-top:10px;">Email Intake: <b id="chk_prog_intake">' + _chkProgress('intake') + '</b> (details on the Email Intake tab) &middot; Contractor Portal &amp; SMS: <b id="chk_prog_portal">' + _chkProgress('portal') + '</b> (details on the SMS &amp; Portal tab)</div>'
      + '</div>';

    // Recurring billing (incl. the Dynamic pricing toggle that prices from the
    // nation's reported home count) now lives on the Subscription Details tab.
    var pBilling =
        '<div class="card"><h3>Recurring billing</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Automated subscription invoicing. On each due date the scheduler generates an invoice from this schedule, advances the next date, and (when Auto-send is on) emails the nation. Generated invoices land in the Invoices tab and count toward Outstanding. Set up the daily scheduler once &mdash; see <code>docs/RECURRING-INVOICING.md</code>.</p>'
      +   '<div id="cn-billing"><div class="empty">Loading schedule...</div></div>'
      + '</div>';

    var _sub  = (n.subscription && typeof n.subscription === 'object') ? n.subscription : {};
    var _subH = Number(_sub.homes) > 0 ? Number(_sub.homes) : null;
    var _subSummary = _subH != null
      ? ('Annual ' + feeFmt(flatSubAnnual(_subH)) + ' &middot; Monthly ' + feeFmt(flatSubMonthly(_subH)) + ' &middot; Setup ' + feeFmt(flatSetup(_subH)))
      : 'Enter the home count to compute the subscription, monthly and setup amounts.';
    var _selCad = function(v){ return _sub.cadence === v ? ' selected' : ''; };
    var _selEm  = function(v){ return _sub.emailMethod === v ? ' selected' : ''; };
    var pSubCard =
        '<div class="card"><h3>Subscription terms</h3>'
      +   '<p class="sub" style="margin:2px 0 10px;font-size:11px;">These auto-fill the generated <b>Software Subscription Agreement</b> (Schedule A). Save them, then generate the PDF on the <b>Agreement</b> tab. The mailing address is on the Agreement tab.</p>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>Homes managed</label><input id="cn-sub-homes-fld" type="number" min="0" step="1" value="' + (_subH != null ? _subH : '') + '" placeholder="e.g. 300"/><div id="cn-sub-homes-hint" class="sub" style="font-size:11px;margin-top:3px;min-height:14px;"></div></div>'
      +     '<div><label>Billing cadence</label><select id="cn-sub-cadence"><option value=""' + (_sub.cadence ? '' : ' selected') + '>&mdash;</option><option value="annual"' + _selCad('annual') + '>Annual</option><option value="monthly"' + _selCad('monthly') + '>Monthly</option></select></div>'
      +   '</div>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>Email delivery method</label><select id="cn-sub-email"><option value=""' + (_sub.emailMethod ? '' : ' selected') + '>&mdash;</option><option value="m365"' + _selEm('m365') + '>Nation\'s own Microsoft 365</option><option value="provider"' + _selEm('provider') + '>Provider-managed (Resend/SendGrid)</option></select></div>'
      +     '<div><label>Initial term (years)</label><input id="cn-sub-term" type="number" min="1" step="1" value="' + (Number(_sub.termYears) > 0 ? Number(_sub.termYears) : 1) + '"/></div>'
      +   '</div>'
      +   '<div style="display:flex;gap:18px;flex-wrap:wrap;margin:8px 0 2px;">'
      +     '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;font-size:13px;"><input type="checkbox" id="cn-sub-ai" style="width:auto;"' + (_sub.ai ? ' checked' : '') + '/> AI Staff Assistant add-on</label>'
      +     '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;font-size:13px;"><input type="checkbox" id="cn-sub-sms" style="width:auto;"' + (_sub.sms ? ' checked' : '') + '/> Text-message (SMS) add-on</label>'
      +   '</div>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>Primary contact for notices &mdash; name</label><input id="cn-sub-contact-name" value="' + esc(_sub.contactName || '') + '"/></div>'
      +     '<div><label>Primary contact &mdash; email</label><input id="cn-sub-contact-email" value="' + esc(_sub.contactEmail || '') + '"/></div>'
      +   '</div>'
      +   '<p class="sub" style="margin:8px 0 0;font-size:12px;"><b><span id="cn-sub-summary">' + _subSummary + '</span></b></p>'
      +   '<div class="msg" id="cn-sub-msg"></div>'
      +   '<div style="margin-top:10px;"><button class="btn" type="button" data-act="save-subscription" data-id="' + esc(n.id) + '">Save subscription details</button></div>'
      + '</div>';
    var pOverview =
        pSubCard
      + pBilling
      + '<div class="card"><h3>Access</h3>'
      +   '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">'
      +     '<a class="btn sm ghost" href="' + nUrl + '" target="_blank" rel="noopener">Open ' + esc(n.subdomain) + '.fnhub.app &rarr;</a>'
      +     (n.supabase_url ? '<button class="btn sm ghost" type="button" data-act="enter" data-id="' + esc(n.id) + '" title="Sign in to this nation as Platform Support (logged both sides; the nation\'s ED is emailed)">Enter as Platform Support</button>' : '')
      +   '</div>'
      +   '<p class="sub" style="margin:6px 0 0;font-size:11px;">Enter opens a signed-in support session on the nation\'s app &mdash; full access, audited on both sides, and the nation\'s ED is notified each time.</p>'
      + '</div>'
      + '<div class="card"><h3>Branding &amp; contact</h3>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>Display name</label><input id="cn-name" value="' + esc(n.display_name) + '"/></div>'
      +     '<div><label>Short code</label><input id="cn-short" value="' + esc(n.short) + '"/></div>'
      +   '</div>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>Primary color</label><input id="cn-color" placeholder="#2e5e4e" value="' + esc(n.primary_color || '') + '"/></div>'
      +     '<div><label>Staff email domain</label><input id="cn-domain" placeholder="nation.ca" value="' + esc(n.email_domain || '') + '"/></div>'
      +   '</div>'
      +   '<label>Housing email</label><input id="cn-housing" placeholder="housing@nation.ca" value="' + esc(n.housing_email || '') + '"/>'
      +   '<label>Logo</label>'
      +   '<div style="display:flex;gap:12px;align-items:center;flex-wrap:wrap;">'
      +     '<div id="cn-logo-preview" style="width:56px;height:56px;border-radius:10px;border:1px solid var(--hair);background-color:var(--bg);background-position:center;background-size:contain;background-repeat:no-repeat;flex:0 0 auto;"></div>'
      +     '<div style="flex:1;min-width:200px;">'
      +       '<div id="cn-logo-drop" style="border:2px dashed var(--hair);border-radius:10px;padding:16px;text-align:center;cursor:pointer;background:var(--bg);transition:border-color .15s, background .15s;">'
      +         '<div style="font-size:22px;line-height:1;margin-bottom:6px;pointer-events:none;">&#128247;</div>'
      +         '<div style="font-size:13px;color:var(--muted);pointer-events:none;">Drag &amp; drop an image here, or <b style="color:var(--ink);">click to choose</b></div>'
      +         '<input id="cn-logo-file" type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" style="display:none;"/>'
      +         '<div id="cn-logo-name" style="font-size:12px;font-weight:600;color:var(--ok);margin-top:8px;min-height:16px;"></div>'
      +       '</div>'
      +       '<div class="sub" style="font-size:11px;margin-top:4px;">Square PNG/JPG/SVG. Applied to the nation\'s header, login, favicon and PDFs. Keep it small (a few hundred KB max).</div>'
      +     '</div>'
      +     '<button class="btn sm ghost" type="button" data-act="logo-clear">Remove</button>'
      +   '</div>'
      +   '<input id="cn-logo" type="hidden" value="' + esc(n.logo || '') + '"/>'
      + '</div>'
      + '<div class="card"><h3>Modules</h3>'
      +   '<p class="sub" style="margin:2px 0 10px;">Turn optional modules <b>on or off</b> for this nation. Turning one <b>on</b> licenses it (allows it) and enables it; turning it <b>off</b> switches it off but keeps it licensed. Saved immediately &mdash; changes take effect on the nation\'s next page load.</p>'
      +   '<div id="cn-modules-body"><div class="empty">Loading modules&hellip;</div></div>'
      +   '<div class="msg" id="cn-mod-enable-msg"></div>'
      + '</div>'
      + '<div class="card"><h3>Status</h3>'
      +   '<label>Onboarding stage ' + onboardingBadge(curOb) + '</label>'
      +   '<select id="cn-onboarding">'
      +     obOpt('not_started','Not started') + obOpt('in_progress','In progress') + obOpt('blocked','Blocked / waiting')
      +     obOpt('ready','Ready to launch') + obOpt('live','Live') + obOpt('complete','Onboarding complete')
      +   '</select>'
      +   '<p class="sub" style="margin:6px 0 10px;">Where this nation is in its onboarding journey &mdash; a project-management flag for the team. Separate from the registry status below (which controls whether the nation goes live).</p>'
      +   '<label>Registry status</label>'
      +   '<select id="cn-status">' + stOpt('provisioning','Provisioning') + stOpt('active','Active') + stOpt('suspended','Suspended') + '</select>'
      +   '<p class="sub" style="margin:6px 0 0;">Only <b>active</b> nations are published to <code>nations_public</code> and resolve at <code>&lt;subdomain&gt;.fnhub.app</code>.</p>'
      +   '<div style="margin-top:10px;">'
      +     (String(n.status||'') === 'suspended'
              ? '<button class="btn sm ghost" type="button" data-act="status" data-status="active" data-id="' + esc(n.id) + '">Resume this nation</button>'
              : '<button class="btn sm danger" type="button" data-act="status" data-status="suspended" data-id="' + esc(n.id) + '">Suspend this nation</button>')
      +   '</div>'
      + '</div>'
      + '<div class="card" id="cn-seller"><h3>Sold by</h3><p class="sub">Loading…</p></div>';

    var pSupabase =
        '<div class="card"><h3>Supabase project</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">The nation\'s own database-per-nation project. The anon key is publishable.</p>'
      +   '<label>Supabase URL</label><input id="cn-url" placeholder="https://xxxx.supabase.co" value="' + esc(n.supabase_url || '') + '"/>'
      +   '<label>Project ref</label>'
      +   '<div style="display:flex;gap:6px;align-items:center;">'
      +     '<input id="cn-ref-view" value="' + esc(_refFromUrl(n.supabase_url) || '') + '" readonly style="background:var(--bg);color:var(--muted);flex:1;" title="Derived from the Supabase URL (the code in https://<ref>.supabase.co). This is what the cost tracker, provisioning, and the function-deploy workflow input key off."/>'
      +     '<button class="btn sm ghost" type="button" data-act="copy-text" data-copy="' + esc(_refFromUrl(n.supabase_url) || '') + '">Copy</button>'
      +   '</div>'
      +   '<label>Supabase anon key</label><input id="cn-anon" placeholder="eyJ..." value="' + esc(n.supabase_anon || '') + '"/>'
      +   '<label>Credentials stored in (reference only — never the secret)</label><input id="cn-cred" placeholder="e.g. 1Password › Supabase › ' + esc(n.subdomain) + '" value="' + esc(n.credentials_note || '') + '"/>'
      +   '<p class="sub" style="margin:4px 0 0;font-size:11px;">Points to where this project\'s <b>database password</b> and <b>service-role key</b> live (a password manager). <b>Do not paste secrets here</b> — this panel is not a secret store; any value saved is readable by a signed-in admin\'s browser.</p>'
      + '</div>'
      + '<div class="card"><h3>Provisioning</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">'
      +     (n.supabase_url
              ? 'This nation already points at a Supabase project. Re-running provisioning replays the bootstrap schema and re-seeds the bucket and first ED against that project.'
              : 'This nation is registered but has no Supabase project yet. Create the project first, then run the wizard to apply the bootstrap schema, create the storage bucket, and seed the first ED.')
      +   '</p>'
      +   '<button class="btn sm ghost" type="button" data-act="provision" data-id="' + esc(n.id) + '">'
      +     (n.supabase_url ? 'Re-run provisioning &rarr;' : 'Provision this nation &rarr;') + '</button>'
      + '</div>'
      + '<div class="card"><h3>AI Assistant key (platform owner\'s key)</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Sets the <b>platform owner\'s (Nation Pathways\') Anthropic API key</b> on this nation\'s Supabase project (the <code>ANTHROPIC_API_KEY</code> Edge Function secret <code>ai-chat</code> and <code>support-chat</code> read). <b>Nation Pathways supplies and pays for this key</b> &mdash; the nation never provides its own and has no separate Anthropic bill; the AI add-on fee covers usage, and the help chat runs on every plan at the platform\'s cost. The key is written to the project and is <b>never stored here</b> &mdash; only a masked marker is kept.</p>'
      +   '<div style="font-size:12px;margin-bottom:8px;">'
      +     (n.ai_key_last4
              ? 'Current: <b>set</b> &middot; ...' + esc(n.ai_key_last4) + (n.ai_key_updated_at ? ' &middot; updated ' + esc(timeAgo(n.ai_key_updated_at)) : '')
              : '<span style="color:var(--muted);">No key set for this nation yet.</span>')
      +   '</div>'
      +   '<label>Anthropic API key</label><input id="cn-ai-key" type="password" autocomplete="off" placeholder="sk-ant-..." value=""/>'
      +   '<p class="sub" style="margin:4px 0 0;font-size:11px;">Requires the nation to have a Supabase project, and the <code>ai-chat</code> function deployed to it (see the provisioning checklist). Leave blank and Save does nothing.</p>'
      +   '<div class="msg" id="cn-ai-msg"></div>'
      +   '<button class="btn sm" type="button" data-act="ai-key-save" data-sub="' + esc(n.subdomain) + '">Save &amp; apply to project</button>'
      + '</div>'
      + '<div class="card"><h3>AI usage limit (monthly token cap)</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Monthly ceiling on this nation\'s AI tokens, enforced server-side by the nation\'s <code>ai-chat</code> function. When the cap is reached the assistant pauses for the rest of the month, then resets. <b>Nation Pathways pays the Anthropic bill, so this is set here</b> &mdash; the nation\'s own Settings card shows it read-only. Platform default: <b>3,000,000 tokens/month</b> (about $10&ndash;30 CAD). Blank = default; <b>0</b> = no cap (unlimited).</p>'
      +   '<div id="cn-ai-limit-body"><div class="empty">Loading current limit&hellip;</div></div>'
      +   '<div class="msg" id="cn-ai-limit-msg"></div>'
      +   '<button class="btn sm" type="button" data-act="ai-limit-save" data-sub="' + esc(n.subdomain) + '">Save limit</button>'
      + '</div>'
      + '<div class="card"><h3>Support login key</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Per-nation signing key for the <b>Enter</b> (support login) feature. The <b>private</b> key stays here on the control plane; you copy the <b>public</b> key into this nation\'s <code>SUPPORT_LOGIN_PUBKEY</code> Edge Function secret. A stolen public key cannot forge a login. Once generated the key is <b>locked</b> &mdash; rotating it invalidates the nation\'s current public key until you re-copy it.</p>'
      +   '<div id="cn-supportkey"><div class="empty">Loading key status...</div></div>'
      + '</div>';

    // Per-nation email delivery config -> nations.email jsonb, published via
    // nations_public and consumed by the nation app at boot (NATION_CONFIG.
    // email_config -> sendNotification passes provider/from per message). NO
    // SECRETS here: API keys live in the nation project's Edge Function
    // secrets, and send-notification only honours a provider whose keys are
    // actually configured server-side.
    var nEmail = (n.email && typeof n.email === 'object') ? n.email : {};
    var provOpt = function(v,l){ return '<option value="' + v + '"' + (String(nEmail.provider||'graph') === v ? ' selected' : '') + '>' + l + '</option>'; };
    var pEmail =
        '<div class="card"><h3>Email delivery</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">How this nation\'s workflow email goes out (application confirmations, work orders, RFQ letters, magic links). This picks the <b>provider and From identity</b> the app requests per message. The matching <b>API keys must be set on the nation\'s own Supabase project</b> (Settings &rarr; Edge Functions &rarr; Secrets: <code>EMAIL_PROVIDER</code>, <code>RESEND_API_KEY</code>/<code>SENDGRID_API_KEY</code> or the <code>GRAPH_*</code> set) &mdash; the function ignores a requested provider whose keys are missing. See the <b>Provision &rarr; Email delivery setup</b> card for the walkthroughs.</p>'
      +   '<label>Provider</label>'
      +   '<select id="cn-em-provider">' + provOpt('graph','Microsoft 365 (Graph) — sends from the nation mailbox') + provOpt('resend','Resend — sends from a verified domain') + provOpt('sendgrid','SendGrid — sends from a verified domain') + '</select>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>From address</label><input id="cn-em-from" placeholder="demo@fnhub.app" value="' + esc(nEmail.from || '') + '"/></div>'
      +     '<div><label>From name</label><input id="cn-em-from-name" placeholder="Demo Nation Housing" value="' + esc(nEmail.from_name || '') + '"/></div>'
      +   '</div>'
      +   '<label>Reply-to (a monitored mailbox)</label><input id="cn-em-reply" placeholder="housing@nation.ca" value="' + esc(nEmail.reply_to || '') + '"/>'
      +   '<p class="sub" style="margin:6px 0 0;font-size:11px;">Resend/SendGrid: the From address must be on a domain verified with that provider (SPF + DKIM), or mail lands in spam. Graph ignores From here &mdash; it sends from the mailbox in the nation project\'s <code>GRAPH_FROM_USER</code> secret. Saved with the <b>Save changes</b> button below; takes effect on the nation\'s next page load.</p>'
      + '</div>'
      + '<div class="card"><h3>Apply to project</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Writes the matching <b>Edge Function secrets</b> straight onto this nation\'s Supabase project via the Management API (like the AI Assistant key) &mdash; no dashboard visit. Sets <code>EMAIL_PROVIDER</code> + the filled-in <code>EMAIL_FROM</code>/<code>EMAIL_FROM_NAME</code>/<code>EMAIL_REPLY_TO</code> from the fields above, plus the provider API key below. Values are written to the project and <b>never stored here</b>.</p>'
      +   '<label>Provider API key (Resend/SendGrid)</label><input id="cn-em-key" type="password" autocomplete="off" placeholder="re_... / SG...."/>'
      +   '<p class="sub" style="margin:4px 0 0;font-size:11px;">Leave the key blank to re-apply only the non-secret values (an already-set key on the project is kept). For <b>Graph</b>, this button sets <code>EMAIL_PROVIDER=graph</code> only &mdash; the <code>GRAPH_*</code> credentials belong to the nation\'s own Microsoft tenant and are set in the Supabase dashboard by hand. Functions pick up new secrets within about a minute.</p>'
      +   '<div class="msg" id="cn-em-msg"></div>'
      +   '<button class="btn sm" type="button" data-act="email-apply" data-sub="' + esc(n.subdomain) + '">Apply to project</button>'
      +   '<p class="sub" style="margin:10px 0 0;font-size:11px;"><b>Verify it end-to-end:</b> use <b>Overview &rarr; Enter as Platform Support</b>, then on the nation\'s app go to <b>Settings &rarr; Notifications &rarr; &ldquo;Send test email&rdquo;</b> &mdash; one click sends a branded test to your address through the nation\'s real pipeline, and failures show the server\'s actual error. (The nation project must have the current Edge Functions deployed.)</p>'
      + '</div>';

    // Email Intake (forward-to-file) per-nation setup checklist. Read-only doc.
    var iaAddr = esc(n.subdomain) + '@fnhub.app';
    var pEmailIntake =
        '<div class="card"><h3>Email Intake &mdash; setup</h3>'
      +   '<p class="sub" style="margin:2px 0 10px;">Staff forward an email to a nation address; it lands in the app under <b>Operations &rarr; Email Intake</b>, where they file it to a unit/tenant (attachments + body go to the unit&rsquo;s documents). One shared Cloudflare Email Worker (<code>housing-email-intake</code>) routes <code>&lt;nation&gt;@fnhub.app</code> to each nation&rsquo;s database via the platform registry. Do these once per nation:</p>'
      +   '<div style="font-size:12px;font-weight:700;color:var(--muted);margin-bottom:2px;">Progress: <span id="chk_prog_intake">' + _chkProgress('intake') + '</span></div>'
      +   '<ol style="list-style:none;margin:0;padding:0;">'
      +     _chkRow('ei_table',    'Table', 'Run the <code>email_intake</code> migration (Fleet migration page). Fleet-wide, so usually already done.')
      +     _chkRow('ei_function', 'Edge function', '<code>email-intake</code> deploys to every nation via CI (with <code>--no-verify-jwt</code>). No action needed.')
      +     _chkRow('ei_secret',   'Secret', 'On <b>this nation&rsquo;s Supabase project</b> (Settings &rarr; Edge Functions &rarr; Secrets) set <code>EMAIL_INTAKE_SECRET</code> to the <b>same shared value</b> configured on the Cloudflare worker.')
      +     _chkRow('ei_routing',  'Cloudflare routing', 'Cloudflare &rarr; <b>fnhub.app</b> &rarr; Email &rarr; Email Routing &rarr; Routing rules &rarr; add pattern <code>' + esc(n.subdomain) + '</code> &rarr; action <b>Send to a Worker</b> &rarr; <code>housing-email-intake</code>. Staff then forward to <code>' + iaAddr + '</code>.')
      +     _chkRow('ei_address',  'App address', 'In the nation app, <b>Settings &rarr; Nation &rarr; Email Intake Address</b> = <code>' + iaAddr + '</code> (this is the default).')
      +     _chkRow('ei_test',     'Test', 'Forward an email to <code>' + iaAddr + '</code>, then check <b>Operations &rarr; Email Intake</b>.')
      +   '</ol>'
      +   '<p class="sub" style="margin:10px 0 0;font-size:11px;"><b>Sender gate:</b> only emails whose sender is an <b>active staff member of this nation</b> create a row &mdash; anything else is dropped (the address is public). Staff forward from their own work address. <b>Do NOT</b> enable Cloudflare Email Routing on the nation&rsquo;s own mail domain (e.g. a Microsoft 365 domain) &mdash; it hijacks the MX and breaks that mail. Use <code>' + iaAddr + '</code>, or have the mail admin auto-forward a friendly address to it. The <code>EMAIL_INTAKE_SECRET</code> must match exactly on the Cloudflare worker and on every nation&rsquo;s Supabase project.</p>'
      + '</div>';

    // SMS / text notifications + Contractor Portal onboarding. The Twilio card
    // writes send-sms's secrets straight onto the nation project (like the Email
    // tab's Apply). Phone auth for the portal login is a dashboard step (the
    // Management API path for Twilio Verify is not wired), documented below.
    var portalUrl = 'https://' + esc(n.subdomain) + '.fnhub.app/contractor-portal.html';
    var pSms =
        '<div class="card"><h3>SMS provider (Twilio)</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Powers the <code>send-sms</code> Edge Function (staff / field / contractor <b>notification</b> texts). Nothing sends unless the <b>SMS / Text Notifications</b> module is licensed (Overview) and enabled in the nation app, the per-event SMS channel is on (Settings &rarr; Notifications), and the recipient has opted in. Give this nation its own Twilio <b>subaccount</b> so STOP/opt-out state and sender reputation stay isolated. Written straight onto the project via the Management API and <b>never stored here</b> (the fields never show saved values &mdash; the status line below reports what is set). <a href="https://console.twilio.com" target="_blank" rel="noopener">Open the Twilio Console &#8599;</a></p>'
      +   '<div id="cn-sms-status" style="font-size:12px;margin-bottom:10px;color:var(--muted);">Checking what is already on the project&hellip;</div>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>Twilio Account SID</label><input id="cn-sms-sid" autocomplete="off" placeholder="AC..." /></div>'
      +     '<div><label>Twilio Auth Token</label><input id="cn-sms-token" type="password" autocomplete="off" placeholder="(secret)"/></div>'
      +   '</div>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>Sender number (E.164)</label><input id="cn-sms-from" placeholder="+17055551234"/></div>'
      +     '<div><label>&hellip;or Messaging Service SID</label><input id="cn-sms-msvc" placeholder="MG..."/></div>'
      +   '</div>'
      +   '<p class="sub" style="margin:4px 0 0;font-size:11px;">Set <b>one</b> sender: a single number (<code>SMS_FROM</code>) or a Messaging Service (<code>TWILIO_MESSAGING_SERVICE_SID</code>, recommended once there is more than one number). <code>SMS_PROVIDER=twilio</code> is set for you. Leave a field blank to keep what is already on the project. The Auth Token is the only credential kept out of the registry entirely.</p>'
      +   '<div class="msg" id="cn-sms-msg"></div>'
      +   '<button class="btn sm" type="button" data-act="sms-apply" data-sub="' + esc(n.subdomain) + '">Apply to project</button>'
      + '</div>'
      + '<div class="card"><h3>SMS activity</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Every text this nation has attempted, grouped by notification <b>event</b> and delivery <b>status</b>, from <code>sms_log</code> (aggregate counts only &mdash; no numbers or message text leave the nation). <b>Failed</b> / <b>Opt-out</b> sends never count toward the billed totals. Most maintenance-request activity notifies by email/in-app, not SMS, so a low count here is normal. Refreshes when a manager opens the nation app\'s <b>Settings &rarr; Data &amp; Storage Usage</b> panel.</p>'
      +   '<div id="cn-sms-activity"><div class="empty">Loading SMS activity&hellip;</div></div>'
      + '</div>'
      + '<div class="card"><h3>Contractor Portal &mdash; setup</h3>'
      +   '<p class="sub" style="margin:2px 0 10px;">Contractors sign in at <a href="' + portalUrl + '" target="_blank" rel="noopener"><code>' + portalUrl + '</code></a> with an SMS one-time code (Supabase phone auth via <b>Twilio Verify</b> &mdash; separate from the notification sender above) and see only their own work orders (enforced by RLS). Do these once per nation:</p>'
      +   '<div style="font-size:12px;font-weight:700;color:var(--muted);margin-bottom:2px;">Progress: <span id="chk_prog_portal">' + _chkProgress('portal') + '</span></div>'
      +   '<ol style="list-style:none;margin:0;padding:0;">'
      +     _chkRow('cp_tables',     'Tables', 'Run <code>20261101_contractor_portal_b1.sql</code> (and <code>20261031_sms_notifications.sql</code> for SMS) from the <b>Fleet migrations</b> page. Fleet-wide and idempotent, so usually already done.')
      +     _chkRow('cp_functions',  'Edge functions', '<code>contractor-claim</code> and <code>send-sms</code> deploy to every nation via CI (the &ldquo;Deploy Supabase Edge Functions&rdquo; workflow). No action.')
      +     _chkRow('cp_phone_auth', 'Phone auth', 'On <b>this nation&rsquo;s Supabase project</b>: Authentication &rarr; Providers &rarr; <b>Phone</b> &rarr; enable &rarr; SMS provider <b>Twilio Verify</b>, then enter the Account SID + Auth Token and a <b>Verify Service SID</b> (Twilio &rarr; Verify &rarr; Services &rarr; Create). This is a dashboard step.')
      +     _chkRow('cp_license',    'License + enable', 'Tick <b>Contractor Portal</b> (and <b>SMS / Text Notifications</b>) under <b>Overview &rarr; Licensed modules</b> and Save, then turn each on in the nation\'s <b>Modules</b> card here.')
      +     _chkRow('cp_invite',     'Invite', 'Staff invite a contractor&rsquo;s known key-contact phone from the contractor card; only an invited phone that is also on the contractor&rsquo;s record can claim a login.')
      +   '</ol>'
      +   '<p class="sub" style="margin:10px 0 0;font-size:11px;"><b>Keep both OFF on the demo nation</b> unless the <code>is_demo</code> SMS guardrail is built &mdash; a live portal/notification send uses real Twilio and would text a real phone.</p>'
      + '</div>';

    var pNotes =
        '<div class="card"><h3>Notes</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Internal log for this nation (calls, decisions, follow-ups). Visible to platform admins only.</p>'
      +   '<div id="cn-notes"><div class="empty">Loading notes...</div></div>'
      +   '<div style="margin-top:10px;"><textarea id="cn-note-body" rows="2" placeholder="Add a note..." style="width:100%;padding:10px 12px;border:1px solid var(--hair);border-radius:9px;font-size:14px;font-family:inherit;resize:vertical;"></textarea></div>'
      +   '<div class="msg" id="cn-note-msg"></div>'
      +   '<button class="btn sm" type="button" data-act="note-add" data-sub="' + esc(n.subdomain) + '">Add note</button>'
      + '</div>';

    // At-a-glance KPI strip (TIC-style tile row) — populated by the invoice +
    // billing renderers (renderNationInvoices / renderNationBilling).
    var pFinanceKpis =
        '<div class="dash-kpis" id="cn-fin-kpis" style="margin:14px 0 2px;">'
      +   '<div class="dash-kpi"><div class="l">Outstanding</div><div class="v" id="kpi-fin-out">&mdash;</div><div class="m" id="kpi-fin-out-m">&nbsp;</div></div>'
      +   '<div class="dash-kpi"><div class="l">Paid (this year)</div><div class="v" id="kpi-fin-paid">&mdash;</div><div class="m" id="kpi-fin-paid-m">&nbsp;</div></div>'
      +   '<div class="dash-kpi"><div class="l">Next scheduled</div><div class="v" id="kpi-fin-next">&mdash;</div><div class="m" id="kpi-fin-next-m">&nbsp;</div></div>'
      +   '<div class="dash-kpi"><div class="l">Overdue</div><div class="v" id="kpi-fin-over">&mdash;</div><div class="m" id="kpi-fin-over-m">&nbsp;</div></div>'
      + '</div>';

    var pProjects =
        '<div class="card"><h3>Projects</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">This nation\'s projects, by Project # and/or PO #. Tag time entries to a project.</p>'
      +   '<div id="cn-projects"><div class="empty">Loading projects...</div></div>'
      + '</div>';

    var pTime =
        '<div class="card"><h3>Time &amp; activities</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Log daily consulting / travel time against a project. Entries accumulate here (unbilled); add them to an invoice from the Invoices card above and they are marked billed. Pick the category through the branching menu &mdash; the rate comes from the contract.</p>'
      +   '<div id="cn-time"><div class="empty">Loading time log...</div></div>'
      + '</div>';

    var pInvoices =
        '<div class="card"><h3>Invoices<button class="btn sm ghost" type="button" data-act="inv-export" data-sub="' + esc(n.subdomain) + '" title="Export all invoices to CSV">&#8681; Export CSV</button></h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Subscription, setup and add-on billing for this nation. Click an invoice number to open its PDF.</p>'
      +   '<div class="fin-chips" id="cn-inv-chips"></div>'
      +   '<div id="cn-invoices"><div class="empty">Loading invoices...</div></div>'
      +   '<details class="fin-create">'
      +     '<summary>New invoice</summary>'
      +     '<div id="cn-inv-carry" style="display:none;background:var(--accent-light);border:1px solid #A9C4BA;border-radius:9px;padding:9px 11px;margin:10px 0;"></div>'
      +     '<div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin-bottom:8px;">'
      +       '<div style="flex:1;min-width:230px;"><label>Add-ons &amp; overages</label>' + _feeScheduleSelectHtml() + '</div>'
      +       '<button class="btn sm" type="button" data-act="inv-add-catalog">Add selected &darr;</button>'
      +     '</div>'
      +     '<p class="sub" style="margin:0 0 8px;font-size:11px;">AI / SMS add-ons and per-use overages. For <b>subscription &amp; setup</b> and <b>consulting / travel</b>, use the builders below. Use &ldquo;+ Add blank line&rdquo; for anything else; fill the amount on custom / at-cost items.</p>'
      +     '<div style="border:1px solid var(--line);border-radius:10px;padding:10px 12px;margin:2px 0 10px;">'
      +       '<div style="font-weight:700;font-size:12px;margin-bottom:2px;">Subscription &amp; setup &mdash; flat plan</div>'
      +       '<p class="sub" style="margin:0 0 8px;font-size:11px;">Add the subscription line priced from the <b>flat plan</b> (' + feeFmt(FLAT_PLAN.base) + ' base + ' + feeFmt(FLAT_PLAN.perHomeMo) + '/home/mo). Enter the home count + cadence; optionally add the one-time setup (' + feeFmt(FLAT_PLAN.setupBase) + ' base + ' + feeFmt(FLAT_PLAN.setupPerHome) + '/home). For <b>recurring</b> billing, prefer the Dynamic pricing toggle above &mdash; it prices from the nation\'s reported home count automatically.</p>'
      +       '<div style="display:grid;grid-template-columns:120px 150px;gap:8px;">'
      +         '<div><label>Homes</label><input id="cn-sub-homes" type="number" step="1" min="0" placeholder="0"/></div>'
      +         '<div><label>Cadence</label><select id="cn-sub-cadence"><option value="monthly">Monthly</option><option value="annual">Annual</option></select></div>'
      +       '</div>'
      +       '<label style="display:flex;align-items:center;gap:8px;font-size:13px;margin-top:8px;"><input type="checkbox" id="cn-sub-setup" style="width:auto;"/> Also add the one-time setup line</label>'
      +       '<div id="cn-sub-hint" class="sub" style="font-size:11px;margin:6px 0;"></div>'
      +       '<button class="btn sm" type="button" data-act="inv-add-sub">Add subscription line &darr;</button>'
      +     '</div>'
      +     '<div id="cn-inv-time" style="display:none;background:var(--accent-light);border:1px solid #A9C4BA;border-radius:9px;padding:9px 11px;margin:2px 0 10px;"></div>'
      +     '<div id="cn-inv-lines"></div>'
      +     '<button class="btn sm ghost" type="button" data-act="inv-add-line" style="margin-top:2px;">+ Add blank line</button>'
      +     '<div style="' + g2 + 'margin-top:12px;">'
      +       '<div><label>Tax rate (%)</label><input id="cn-inv-tax" type="number" step="0.01" min="0" placeholder="0" value="0"/></div>'
      +       '<div><label>Due date</label><input id="cn-inv-due" type="date" value="' + _dPlus(30) + '"/><div class="sub" style="font-size:11px;margin-top:2px;">Defaults to 30 days after today (net 30).</div></div>'
      +     '</div>'
      +     '<div style="display:grid;grid-template-columns:150px 110px 1fr;gap:10px;">'
      +       '<div><label>Discount</label><select id="cn-inv-disc-type"><option value="">None</option><option value="percent">Percent (%)</option><option value="fixed">Fixed ($)</option></select></div>'
      +       '<div><label>Value</label><input id="cn-inv-disc-value" type="number" step="0.01" min="0" placeholder="0"/></div>'
      +       '<div><label>Reason shown on invoice (optional)</label><input id="cn-inv-disc-label" placeholder="e.g. Multi-nation partnership discount"/></div>'
      +     '</div>'
      +     '<p class="sub" style="margin:2px 0 8px;font-size:11px;">The discount is taken off the subtotal <b>before tax</b> and prints as its own line on the PDF.</p>'
      +     '<label>Invoice notes (optional)</label><input id="cn-inv-notes" placeholder="Payable within 30 days; e-transfer to..."/>'
      +     '<div class="msg" id="cn-inv-msg"></div>'
      +     '<button class="btn" type="button" data-act="inv-create" data-sub="' + esc(n.subdomain) + '" data-id="' + esc(n.id) + '">Create invoice &amp; PDF</button>'
      +   '</details>'
      + '</div>';

    var pAgreement =
        '<div class="card"><h3>Agreements</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Generate this nation\'s agreements as PDFs from the party details below. Each is saved to the document library.</p>'
      +   '<label>Nation legal name (party)</label><input id="cn-agr-name" value="' + esc(n.display_name || '') + '"/>'
      +   '<label>Administrative / mailing office address</label><input id="cn-agr-addr" placeholder="123 Main St, Town, ON  A1A 1A1" value="' + esc(n.office_address || '') + '"/>'
      +   '<div class="sub" style="margin:4px 0 0;font-size:11px;">Saved on the nation record and reused on the agreements + recurring-invoice header. Generating either agreement also saves it.</div>'
      +   '<div class="msg" id="cn-agr-msg"></div>'
      +   '<div style="display:flex;gap:8px;flex-wrap:wrap;">'
      +     '<button class="btn ghost" type="button" data-act="agr-save-addr" data-id="' + esc(n.id) + '">Save address</button>'
      +     '<button class="btn" type="button" data-act="gen-agreement" data-id="' + esc(n.id) + '">Subscription agreement PDF</button>'
      +     '<button class="btn" type="button" data-act="gen-consulting-sla" data-id="' + esc(n.id) + '">Consulting services agreement PDF</button>'
      +   '</div>'
      +   '<div class="sub" style="margin:6px 0 0;font-size:11px;">The <b>subscription agreement</b> covers the software platform; the <b>consulting services agreement</b> covers hourly / fixed-price professional work (the Time &amp; activities billing) &mdash; rates come from the same fee schedule.</div>'
      + '</div>';

    var pDocuments =
        '<div class="card"><h3>Documents</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Signed agreements, BCRs, invoices and other files for this nation. Stored privately on the control plane.</p>'
      +   '<div id="cn-docs"><div class="empty">Loading documents...</div></div>'
      +   '<div style="margin-top:14px;">'
      +     '<label>Document type for new uploads</label>'
      +     '<select id="cn-doc-kind"><option value="agreement">Agreement</option><option value="bcr">BCR</option><option value="other" selected>Other</option></select>'
      +     '<div id="cn-doc-drop" style="margin-top:10px;border:2px dashed var(--hair);border-radius:10px;padding:18px 16px;text-align:center;cursor:pointer;background:var(--bg);transition:border-color .15s, background .15s;">'
      +       '<div style="font-size:22px;line-height:1;margin-bottom:6px;pointer-events:none;">&#128228;</div>'
      +       '<div style="font-size:13px;color:var(--muted);pointer-events:none;">Drag &amp; drop a file here, or <b style="color:var(--ink);">click to choose</b></div>'
      +       '<input id="cn-doc-file" type="file" style="display:none;" data-sub="' + esc(n.subdomain) + '"/>'
      +       '<div id="cn-doc-name" style="font-size:12px;font-weight:600;color:var(--ok);margin-top:8px;min-height:16px;"></div>'
      +     '</div>'
      +   '</div>'
      +   '<div class="msg" id="cn-doc-msg"></div>'
      + '</div>';

    return '<div class="nic-shell">'
      + '<div class="nic-hero">'
      +   '<button class="back" type="button" data-act="home">&larr; All nations</button>'
      +   '<h1>' + esc(n.display_name) + '</h1>'
      +   '<div class="nic-sub"><code>' + esc(n.subdomain) + '.fnhub.app</code> &middot; Nation Information Card</div>'
      + '</div>'
      + '<div class="nic-strip">'
      +   '<div class="nic-strip-tile"><div class="l">Status</div><div class="v"><span class="pill ' + esc(n.status||'provisioning') + '">' + esc(n.status||'provisioning') + '</span></div></div>'
      +   '<div class="nic-strip-tile"><div class="l">Texts sent</div><div class="v" id="cn-sum-sms" style="color:var(--muted);">&mdash;</div></div>'
      +   '<div class="nic-strip-tile"><div class="l">Data usage</div><div class="v" id="cn-sum-usage" style="color:var(--muted);">&mdash;</div></div>'
      +   '<div class="nic-strip-tile"><div class="l">Outstanding</div><div class="v" id="cn-sum-inv" style="color:var(--muted);">&mdash;</div></div>'
      + '</div>'
      + '<div class="nic-tabs">'
      +   tab('finance', 'Finance', true) + tab('overview', 'Subscription Details') + tab('setup', 'Setup') + tab('supabase', 'Config') + tab('email', 'Email Config') + tab('emailintake', 'Email Intake') + tab('sms', 'SMS & Portal') + tab('agreement', 'Agreement')
      +   tab('notes', 'Notes') + tab('documents', 'Documents')
      + '</div>'
      + '<div class="nic-body">'
      +   panel('overview', pOverview) + panel('setup', pSetupCard) + panel('supabase', pSupabase) + panel('email', pEmail) + panel('emailintake', pEmailIntake)
      +   panel('sms', pSms) + panel('agreement', pAgreement) + panel('finance', pFinanceKpis
      +     '<div class="fin-subtabs">'
      +       '<button class="fin-subtab active" type="button" data-act="fin-tab" data-fintab="invoices">Invoices</button>'
      +       '<button class="fin-subtab" type="button" data-act="fin-tab" data-fintab="projects">Projects</button>'
      +       '<button class="fin-subtab" type="button" data-act="fin-tab" data-fintab="time">Time &amp; activities</button>'
      +     '</div>'
      +     '<div class="fin-subpanel active" data-finpanel="invoices">' + pInvoices + '</div>'
      +     '<div class="fin-subpanel" data-finpanel="projects">' + pProjects + '</div>'
      +     '<div class="fin-subpanel" data-finpanel="time">' + pTime + '</div>', true)
      +   panel('notes', pNotes) + panel('documents', pDocuments)
      + '</div>'
      + '<div class="nic-footer">'
      +   '<div class="msg" id="cn-msg"></div>'
      +   '<button class="btn" id="cn-save" type="button" data-act="save-config" data-id="' + esc(n.id) + '">Save changes</button>'
      + '</div>'
      + '</div>';
  }
  window.nicTab = function(name){
    Array.prototype.forEach.call(document.querySelectorAll('.nic-tab'), function(b){ b.classList.toggle('active', b.getAttribute('data-tab') === name); });
    Array.prototype.forEach.call(document.querySelectorAll('.nic-panel'), function(p){ p.classList.toggle('active', p.getAttribute('data-panel') === name); });
    // Dashboard rail + page-hero. Only react to real dashboard-section names, so
    // switching a nation-detail tab (overview/supabase/...) — whose rail is now
    // always present — doesn't clear the rail highlight or touch the hero.
    var rail = document.querySelector('.rail');
    if (rail && DASH_NAV.some(function(m){ return m.k === name; })){
      Array.prototype.forEach.call(rail.querySelectorAll('button[data-tab]'), function(b){ b.classList.toggle('active', b.getAttribute('data-tab') === name); });
      var meta = dashNavMeta(name);
      var ic = document.getElementById('dash-hero-ic'); if (ic) ic.innerHTML = meta.icon;
      var tx = document.getElementById('dash-hero-tx'); if (tx) tx.innerHTML = dashHeroTx(meta);
    }
    if (name === 'business' && typeof window.renderBusinessConfig === 'function') window.renderBusinessConfig(document.getElementById('biz-root'));
    if (name === 'resellers' && typeof window.renderResellers === 'function') window.renderResellers();
    if (name === 'bookkeeping' && typeof window.renderBookkeeping === 'function') window.renderBookkeeping();
    if (name === 'businessplan' && typeof window.renderBusinessPlan === 'function') window.renderBusinessPlan();
    if (name === 'support' && typeof window.renderPlatformSupport === 'function') window.renderPlatformSupport();
    if (name === 'requests' && typeof window.renderBuildTickets === 'function') window.renderBuildTickets();
    if (name === 'pricing'  && typeof window.renderPricing === 'function') window.renderPricing();
    if (name === 'marketing' && typeof window.renderMarketing === 'function') window.renderMarketing();
    if (name === 'library'  && typeof window.renderLibrary === 'function') window.renderLibrary();
  };

  // ===== Pricing calculator (Dashboard -> Pricing) ===========================
  // A self-contained calculator for the flat per-home plan: a base platform fee
  // plus a flat rate per home on every home, with editable setup and add-ons.
  // Purely local arithmetic (nothing saved). The same FLAT_PLAN now drives the
  // contract Schedule A ({{FEE_*}} tokens), the dynamic invoice line and the
  // recurring-invoices edge function -- this is a what-if calculator over it.
  window.renderPricing = function(){
    var root = document.getElementById('pricing-root');
    if (!root) return;
    var INP = 'font-family:var(--sans);font-size:14px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);font-variant-numeric:tabular-nums;';
    function prfield(label, id, val, step, prefix){
      return '<label style="display:block;font-size:13px;font-weight:600;color:var(--ink);margin-top:12px;">' + esc(label)
        + '<div style="display:flex;align-items:center;gap:6px;margin-top:4px;">'
        + (prefix ? '<span style="color:var(--muted);font-weight:700;">' + prefix + '</span>' : '')
        + '<input type="number" id="' + id + '" value="' + val + '" min="0" step="' + step + '" style="' + INP + 'width:140px;"></div></label>';
    }
    function prout(label, id, bold){
      return '<div style="display:flex;justify-content:space-between;align-items:baseline;padding:5px 0;' + (bold ? 'font-weight:700;' : '') + '">'
        + '<span style="font-size:13px;color:' + (bold ? 'var(--ink)' : 'var(--muted)') + ';">' + esc(label) + '</span>'
        + '<span id="' + id + '" style="font-variant-numeric:tabular-nums;font-size:' + (bold ? '15px' : '13px') + ';color:var(--ink);">—</span></div>';
    }
    root.innerHTML =
      '<div class="price-subtabs">'
      +   '<button class="price-subtab active" type="button" data-act="price-tab" data-pricetab="flat">Flat plan</button>'
      +   '<button class="price-subtab" type="button" data-act="price-tab" data-pricetab="hourly">Hourly rate</button>'
      +   '<button class="price-subtab" type="button" data-act="price-tab" data-pricetab="travel">Travel rates</button>'
      + '</div>'
      + '<div class="price-subpanel active" data-pricepanel="flat">'
      + '<div style="font-family:var(--sans);display:grid;grid-template-columns:1fr 1fr;gap:18px;align-items:start;margin-top:14px;">'
      + '<form id="pr-form" style="background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px;">'
      +   '<h3 style="margin:0 0 4px;font-size:14px;">Flat per-home plan</h3>'
      +   '<p style="font-size:12px;color:var(--muted);margin:0 0 4px;">A base platform fee plus a flat rate per home, on every home. Every value is editable.</p>'
      +   prfield('Homes managed', 'pr-homes', '300', '1')
      +   prfield('Base platform fee / year', 'pr-base', String(FLAT_PLAN.base), '10', '$')
      +   prfield('Per home / month', 'pr-permo', String(FLAT_PLAN.perHomeMo), '0.25', '$')
      +   '<hr style="border:none;border-top:1px solid var(--line);margin:14px 0 2px;">'
      +   prfield('Setup — base fee', 'pr-setup-base', String(FLAT_PLAN.setupBase), '100', '$')
      +   prfield('Setup — per unit', 'pr-setup-per', String(FLAT_PLAN.setupPerHome), '1', '$')
      +   '<label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink);margin-top:12px;"><input type="checkbox" id="pr-ai-on"> AI Staff Assistant / mo <span style="color:var(--muted);">$</span><input type="number" id="pr-ai" value="' + FLAT_PLAN.aiMo + '" min="0" step="5" style="' + INP + 'width:80px;"></label>'
      +   '<label style="display:flex;align-items:center;gap:8px;font-size:13px;color:var(--ink);margin-top:8px;"><input type="checkbox" id="pr-sms-on"> Text notifications / mo <span style="color:var(--muted);">$</span><input type="number" id="pr-sms" value="' + FLAT_PLAN.smsMo + '" min="0" step="5" style="' + INP + 'width:80px;"></label>'
      + '</form>'
      + '<div style="background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px;">'
      +   '<h3 style="margin:0 0 10px;font-size:14px;">This nation would pay</h3>'
      +   prout('Subscription / year', 'pr-out-sub')
      +   prout('Billed monthly (annual/12 +10%)', 'pr-out-monthly')
      +   prout('Effective per home / year', 'pr-out-perhome')
      +   prout('Add-ons / year', 'pr-out-addons')
      +   '<div style="border-top:1px solid var(--line);margin:8px 0;"></div>'
      +   prout('All-in, ongoing / year', 'pr-out-allin', true)
      +   prout('One-time setup', 'pr-out-setup')
      +   prout('Year 1 (all-in + setup)', 'pr-out-y1', true)
      +   '<p style="font-size:11px;color:var(--muted);margin:12px 0 0;line-height:1.5;">A what-if calculator. The same flat plan drives the subscription agreement (Schedule A), the dynamic per-invoice pricing and the recurring-invoices generator; editing the values here does not change what nations are billed.</p>'
      + '</div>'
      + '</div>'
      + '</div>'  // end flat panel
      + '<div class="price-subpanel" data-pricepanel="hourly"><div id="hourly-rate-root" style="margin-top:14px;"></div></div>'
      + '<div class="price-subpanel" data-pricepanel="travel"><div id="travel-rates-root" style="margin-top:14px;"></div></div>';
    function num(id, d){ var el = root.querySelector('#' + id); var v = el ? parseFloat(el.value) : NaN; return isFinite(v) ? v : d; }
    function set(id, t){ var el = root.querySelector('#' + id); if (el) el.textContent = t; }
    function money(v){ return '$' + (Number(v) || 0).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
    function recompute(){
      var homes  = Math.max(0, num('pr-homes', 300));
      var sub    = num('pr-base', FLAT_PLAN.base) + homes * num('pr-permo', FLAT_PLAN.perHomeMo) * 12;
      var setup  = num('pr-setup-base', FLAT_PLAN.setupBase) + homes * num('pr-setup-per', FLAT_PLAN.setupPerHome);  // base fee + per-unit x units
      var aiOn   = root.querySelector('#pr-ai-on').checked;
      var smsOn  = root.querySelector('#pr-sms-on').checked;
      var addons = (aiOn ? num('pr-ai', FLAT_PLAN.aiMo) * 12 : 0) + (smsOn ? num('pr-sms', FLAT_PLAN.smsMo) * 12 : 0);
      var monthly = Math.round((sub / 12) * 1.1 / 5) * 5;  // the existing annual/12 +10%, rounded to $5
      var allIn  = sub + addons;
      set('pr-out-sub', money(sub) + '/yr');
      set('pr-out-monthly', money(monthly) + '/mo');
      set('pr-out-perhome', homes > 0 ? money(sub / homes) + '/home' : '—');
      set('pr-out-addons', addons > 0 ? money(addons) + '/yr' : '—');
      set('pr-out-allin', money(allIn) + '/yr');
      set('pr-out-setup', money(setup));
      set('pr-out-y1', money(allIn + setup));
    }
    root.addEventListener('input', recompute);
    recompute();
    // Hourly professional-services rate (persisted; flows into contracts + time billing).
    _ensureHourlyLoaded().then(function(){ if (typeof renderHourlyRate === 'function') renderHourlyRate(); });
    // Travel rate schedule (NJC) editable card below the calculator.
    _njcEnsureLoaded().then(function(){ if (typeof renderTravelRates === 'function') renderTravelRates(); });
  };

  // ===== Hourly professional-services rate ===================================
  // The Provider's hourly rate (consulting / data work / training / custom
  // reports). Persisted on platform_owner.hourly_rate and read by feePrice(), so
  // editing it here updates the subscription + consulting agreements, travel time
  // (50%), the dynamic invoice line and the Time & activities log in one place.
  window.renderHourlyRate = function(){
    var mount = document.getElementById('hourly-rate-root'); if (!mount) return;
    var INP = 'font-family:var(--sans);font-size:14px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);font-variant-numeric:tabular-nums;';
    var hr = _effectiveHourly();
    var isDefault = (_hourlyRate == null);
    mount.innerHTML =
      '<div style="font-family:var(--sans);background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px;">'
      + '<h3 style="margin:0 0 4px;font-size:14px;">Hourly rate <span style="color:var(--muted);font-weight:500;">&mdash; professional services</span></h3>'
      + '<p style="font-size:12px;color:var(--muted);margin:0 0 12px;">Consulting, data work, training and custom reports. This rate prints in the subscription &amp; consulting agreements, sets travel time (50%) and the Time &amp; activities billing &mdash; one source for all of them.' + (isDefault ? ' <b>Using the built-in default</b> until you save a rate.' : '') + '</p>'
      + '<div style="display:flex;align-items:center;gap:16px;flex-wrap:wrap;">'
      +   '<label style="font-size:13px;font-weight:600;color:var(--ink);">Rate / hour<div style="display:flex;align-items:center;gap:6px;margin-top:4px;"><span style="color:var(--muted);font-weight:700;">$</span><input type="number" id="pr-hourly" value="' + esc(String(hr)) + '" min="0" step="5" style="' + INP + 'width:120px;"></div></label>'
      +   '<div style="font-size:12px;color:var(--muted);">Travel time (50%): <b id="pr-hourly-travel" style="color:var(--ink);">' + feeFmt(Math.round(hr * 0.5 * 100) / 100) + '/hr</b></div>'
      +   '<button class="btn" type="button" data-act="pr-save-hourly">Save hourly rate</button>'
      +   '<span class="msg" id="pr-hourly-msg" style="font-size:12px;"></span>'
      + '</div>'
      + '</div>';
    var inp = document.getElementById('pr-hourly');
    if (inp) inp.addEventListener('input', function(){
      var v = parseFloat(inp.value) || 0; var t = document.getElementById('pr-hourly-travel');
      if (t) t.textContent = feeFmt(Math.round(v * 0.5 * 100) / 100) + '/hr';
    });
  };
  window.prSaveHourly = async function(){
    var inp = document.getElementById('pr-hourly');
    var val = inp ? (parseFloat(inp.value) || 0) : 0;
    if (!(val > 0)){ setMsg('pr-hourly-msg', 'Enter an hourly rate.'); return; }
    val = Math.round(val * 100) / 100;
    var r = await api('PATCH', '/platform_owner?id=eq.1', { hourly_rate: val, updated_by: jwtEmail(), updated_at: new Date().toISOString() }, 'return=minimal');
    if (r.ok){
      _hourlyRate = val;
      if (_provOwner && typeof _provOwner === 'object') _provOwner.hourly_rate = val;   // keep the cache in sync for contracts
      await audit('owner_hourly_rate_saved', '-', feeFmt(val) + '/hr');
      setMsg('pr-hourly-msg', 'Saved.', 'ok');
      renderHourlyRate();
    } else {
      setMsg('pr-hourly-msg', 'Could not save (is owner_hourly_rate.sql run?).');
    }
  };

  // ===== Travel rate schedule (NJC Travel Directive) =========================
  // The mileage + meal per-diem rates that drive travel billing on the time log
  // (and print in the consulting agreement's Schedule A). Editable + saved to the
  // platform_travel_rates single row. PR C adds a "Scrape current NJC rates"
  // button that fills this card from the NJC site for review before saving.
  window.renderTravelRates = function(){
    var mount = document.getElementById('travel-rates-root'); if (!mount) return;
    var rates = _njcRates();
    var INP = 'font-family:var(--sans);font-size:13px;padding:5px 7px;border:1px solid var(--line);border-radius:7px;background:var(--surface);color:var(--ink);font-variant-numeric:tabular-nums;';
    function kmRowsHtml(){
      return (_njcKilometric()).map(function(k, i){
        return '<tr data-km-row="' + i + '">'
          + '<td style="padding:3px 6px 3px 0;"><input data-km="jurisdiction" value="' + esc(k.jurisdiction || '') + '" style="' + INP + 'width:100%;"></td>'
          + '<td style="padding:3px 0;width:120px;"><div style="display:flex;align-items:center;gap:4px;"><input data-km="cents" type="number" min="0" step="0.1" value="' + esc(String(k.cents_per_km == null ? '' : k.cents_per_km)) + '" style="' + INP + 'width:80px;"><span style="color:var(--muted);font-size:12px;">&cent;/km</span></div></td>'
          + '<td style="width:30px;text-align:right;"><button class="btn sm danger" type="button" data-act="tr-km-del" data-i="' + i + '" title="Remove">&times;</button></td></tr>';
      }).join('');
    }
    var m = _njcMeals();
    var _d10 = function(ts){ return String(ts || '').slice(0, 10); };
    var stamp = rates.scraped_at ? ('Last scraped ' + _d10(rates.scraped_at)) : (rates.updated_at ? ('Last saved ' + _d10(rates.updated_at)) : 'Built-in defaults — not yet saved');
    mount.innerHTML =
      '<div style="font-family:var(--sans);background:var(--surface);border:1px solid var(--line);border-radius:12px;padding:16px;">'
      + '<div style="display:flex;justify-content:space-between;align-items:baseline;flex-wrap:wrap;gap:8px;">'
      +   '<h3 style="margin:0;font-size:14px;">Travel rate schedule <span style="color:var(--muted);font-weight:500;">&mdash; NJC Travel Directive</span></h3>'
      +   '<span style="font-size:11px;color:var(--muted);">' + esc(stamp) + '</span>'
      + '</div>'
      + '<p style="font-size:12px;color:var(--muted);margin:4px 0 12px;">These rates auto-calculate travel on the Time &amp; activities log (mileage = km &times; rate; meals = days &times; per-diem) and print in the consulting agreement&rsquo;s Schedule A.</p>'
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:18px;align-items:start;">'
      +   '<div>'
      +     '<div style="font-weight:700;font-size:13px;margin-bottom:6px;">Kilometric (per province / territory)</div>'
      +     '<table style="width:100%;border-collapse:collapse;"><tbody id="tr-km-body">' + kmRowsHtml() + '</tbody></table>'
      +     '<button class="btn sm" type="button" data-act="tr-km-add" style="margin-top:8px;">+ Add jurisdiction</button>'
      +   '</div>'
      +   '<div>'
      +     '<div style="font-weight:700;font-size:13px;margin-bottom:6px;">Meal per-diem (per day)</div>'
      +     ['breakfast','lunch','dinner','incidentals'].map(function(key){
            var label = key.charAt(0).toUpperCase() + key.slice(1);
            return '<label style="display:flex;justify-content:space-between;align-items:center;gap:8px;font-size:13px;margin:4px 0;"><span>' + label + '</span><span style="color:var(--muted);">$</span><input data-meal="' + key + '" type="number" min="0" step="0.01" value="' + esc(String(m[key] == null ? '' : m[key])) + '" style="' + INP + 'width:90px;"></label>';
          }).join('')
      +     '<div style="display:flex;justify-content:space-between;border-top:1px solid var(--line);margin-top:6px;padding-top:6px;font-weight:700;font-size:13px;"><span>Daily total</span><span id="tr-meal-total">' + feeFmt(_njcMealDaily()) + '</span></div>'
      +     '<label style="display:block;font-size:12px;color:var(--ink);margin-top:12px;">Effective date<input id="tr-eff" value="' + esc(rates.effective_date || '') + '" placeholder="e.g. 2026-10-01" style="' + INP + 'width:100%;margin-top:3px;"></label>'
      +     '<label style="display:block;font-size:12px;color:var(--ink);margin-top:8px;">Source URL<input id="tr-src" value="' + esc(rates.source_url || '') + '" style="' + INP + 'width:100%;margin-top:3px;"></label>'
      +   '</div>'
      + '</div>'
      + '<div style="display:flex;gap:8px;align-items:center;margin-top:14px;">'
      +   '<button class="btn" type="button" data-act="tr-save">Save rate schedule</button>'
      +   '<button class="btn ghost" type="button" data-act="tr-scrape" id="tr-scrape-btn">&#8681; Scrape current NJC rates</button>'
      +   '<span class="msg" id="tr-msg" style="font-size:12px;"></span>'
      + '</div>'
      + '<div style="margin-top:14px;padding-top:14px;border-top:1px solid var(--line);">'
      +   '<div style="font-weight:700;font-size:13px;">Platform AI key</div>'
      +   '<p class="sub" style="font-size:11px;margin:3px 0 8px;max-width:520px;">The <b>Scrape current NJC rates</b> button (and the admin help assistant) use the platform&rsquo;s own Anthropic key. Set it here &mdash; the panel writes it onto the platform project&rsquo;s <code>ANTHROPIC_API_KEY</code> secret (never stored here), the same way the per-nation AI key is set. Takes effect within a minute.</p>'
      +   '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">'
      +     '<input id="tr-plat-key" type="password" autocomplete="off" placeholder="sk-ant-..." style="font-family:var(--sans);font-size:13px;padding:6px 8px;border:1px solid var(--line);border-radius:8px;background:var(--surface);color:var(--ink);min-width:240px;"/>'
      +     '<button class="btn sm" type="button" data-act="tr-plat-key-save">Save &amp; apply to project</button>'
      +     '<span class="msg" id="tr-plat-msg" style="font-size:12px;"></span>'
      +   '</div>'
      + '</div>'
      + '</div>';
    // Live daily-total as meal fields change.
    mount.addEventListener('input', function(ev){
      if (ev.target && ev.target.getAttribute && ev.target.getAttribute('data-meal') != null){
        var t = 0; mount.querySelectorAll('[data-meal]').forEach(function(el){ t += parseFloat(el.value) || 0; });
        var tt = document.getElementById('tr-meal-total'); if (tt) tt.textContent = feeFmt(Math.round(t * 100) / 100);
      }
    });
  };
  // Collect the edited rate schedule from the card.
  function _trCollect(){
    var mount = document.getElementById('travel-rates-root'); if (!mount) return null;
    var km = [];
    mount.querySelectorAll('#tr-km-body tr[data-km-row]').forEach(function(tr){
      var j = (tr.querySelector('[data-km="jurisdiction"]') || {}).value || '';
      var c = parseFloat((tr.querySelector('[data-km="cents"]') || {}).value || '');
      if (j.trim() && isFinite(c)) km.push({ jurisdiction: j.trim(), cents_per_km: Math.round(c * 10) / 10 });
    });
    var meals = {};
    ['breakfast','lunch','dinner','incidentals'].forEach(function(key){
      var el = mount.querySelector('[data-meal="' + key + '"]'); meals[key] = Math.round((parseFloat(el ? el.value : '0') || 0) * 100) / 100;
    });
    return { km: km, meals: meals, effective_date: (document.getElementById('tr-eff') || {}).value || '', source_url: (document.getElementById('tr-src') || {}).value || '' };
  }
  window.trAddKm = function(){
    var c = _trCollect(); if (!c) return;
    c.km.push({ jurisdiction: '', cents_per_km: 0 });
    window._njcRates = { kilometric: c.km, meals: c.meals, effective_date: c.effective_date, source_url: c.source_url };
    renderTravelRates();
  };
  window.trDelKm = function(i){
    var c = _trCollect(); if (!c) return;
    c.km.splice(Number(i), 1);
    window._njcRates = { kilometric: c.km, meals: c.meals, effective_date: c.effective_date, source_url: c.source_url };
    renderTravelRates();
  };
  window.trSaveRates = async function(){
    var c = _trCollect(); if (!c){ return; }
    if (!c.km.length){ setMsg('tr-msg', 'Add at least one kilometric rate.'); return; }
    var payload = { id: 'current', kilometric: c.km, meals: c.meals, effective_date: c.effective_date || null, source_url: c.source_url || null, updated_by: jwtEmail(), updated_at: new Date().toISOString() };
    var r = await api('POST', '/platform_travel_rates', payload, 'resolution=merge-duplicates,return=minimal');
    if (r.ok){
      window._njcRates = { kilometric: c.km, meals: c.meals, effective_date: c.effective_date, source_url: c.source_url, updated_at: payload.updated_at };
      _njcLoaded = true;
      await audit('travel_rates_saved', '-', c.km.length + ' jurisdictions');
      setMsg('tr-msg', 'Saved.', 'ok');
    } else {
      setMsg('tr-msg', 'Could not save (is platform_travel_rates.sql run?).');
    }
  };
  // Scrape the current NJC Travel Directive rates (backend edge function) and
  // fill the card for REVIEW. Nothing is saved until the admin clicks Save.
  window.trScrapeRates = async function(){
    var btn = document.getElementById('tr-scrape-btn');
    setMsg('tr-msg', 'Fetching current NJC rates...');
    if (btn){ btn.disabled = true; }
    try {
      var r = await afetch(PBASE + '/functions/v1/scrape-travel-rates', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({})
      });
      var d = await r.json().catch(function(){ return {}; });
      if (!r.ok || !d.ok){ setMsg('tr-msg', (d && d.error) ? d.error : 'Scrape failed.'); if (btn){ btn.disabled = false; } return; }
      // Merge over the current edits: keep what the scrape did not return.
      var cur = _trCollect() || { km: _njcKilometric(), meals: _njcMeals(), effective_date: '', source_url: '' };
      var km = (Array.isArray(d.kilometric) && d.kilometric.length) ? d.kilometric : cur.km;
      var meals = {};
      ['breakfast','lunch','dinner','incidentals'].forEach(function(k){
        meals[k] = (d.meals && isFinite(Number(d.meals[k])) && Number(d.meals[k]) > 0) ? Number(d.meals[k]) : (cur.meals[k] || 0);
      });
      window._njcRates = {
        kilometric: km, meals: meals,
        effective_date: d.effective_date || cur.effective_date || '',
        source_url: d.source_url || cur.source_url || '',
        scraped_at: d.scraped_at || new Date().toISOString()
      };
      renderTravelRates();
      var nseg = (d.failed && d.failed.length) ? (' (' + d.failed.length + ' source(s) could not be fetched)') : '';
      setMsg('tr-msg', 'Fetched ' + km.length + ' kilometric rate(s)' + (Object.keys(meals).length ? ' + meal per-diem' : '') + nseg + '. Review, then Save.', 'ok');
    } catch (e) {
      setMsg('tr-msg', 'Scrape failed - please try again.');
      if (btn){ btn.disabled = false; }
    }
  };
  // Set the PLATFORM project's own Anthropic key (used by the Scrape button +
  // the admin help assistant) via set-nation-secret's platform target. The key
  // is written onto the platform project's ANTHROPIC_API_KEY secret and never
  // stored here -- same pattern as the per-nation AI key card.
  window.trSavePlatformKey = async function(){
    var el = document.getElementById('tr-plat-key');
    var key = el ? (el.value || '').trim() : '';
    if (key.length < 8){ setMsg('tr-plat-msg', 'Paste the Anthropic key (sk-ant-...).'); return; }
    setMsg('tr-plat-msg', 'Applying...');
    try {
      var r = await afetch(PBASE + '/functions/v1/set-nation-secret', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target: 'platform', name: 'ANTHROPIC_API_KEY', value: key })
      });
      var d = await r.json().catch(function(){ return {}; });
      if (r.ok && d.ok){
        if (el) el.value = '';
        await audit('platform_ai_key_set', '-', '...' + (d.last4 || ''));
        setMsg('tr-plat-msg', 'Saved. The key is set on the platform project (takes effect within a minute).', 'ok');
      } else {
        setMsg('tr-plat-msg', (d && d.error === 'SB_MGMT_TOKEN not set on the platform project') ? 'The platform is missing its Management API token (SB_MGMT_TOKEN).' : ((d && (d.detail || d.error)) || 'Could not apply the key.'));
      }
    } catch (e) { setMsg('tr-plat-msg', 'Network error - please try again.'); }
  };

  // ===== Requests (development ticket queue) ==================================
  // A plain-language intake that turns a feature / update / fix request into an
  // optimized build prompt, saved to the control-plane `platform_build_tickets`
  // table (super-admin RLS; run supabase/platform/build_tickets.sql). The admin
  // browser reads/writes directly as a verified super-admin. Dashboard -> Requests.
  var RQ_TYPES = ['New feature','Change to something','Fix a problem','Performance','Security','Refactor / cleanup','Audit / review','Wording change','New report / export','Question / idea'];
  // Per-type guidance injected into the prompt so tech requests are framed right.
  var RQ_TYPE_NUDGE = {
    'Security':'This is a SECURITY task: weigh authentication/authorization, RLS, input validation / injection, data exposure across roles and nations, and secrets handling. Gate by role and the multi-tenant boundary, and call out any risk you find even if it is outside the immediate ask.',
    'Audit / review':'This is an AUDIT / REVIEW: investigate and REPORT findings (most-severe first), verifying each before you report it. Do NOT change behaviour unless I ask -- propose fixes and wait.',
    'Refactor / cleanup':'This is a REFACTOR: do NOT change behaviour. Keep the same inputs/outputs, follow existing patterns, reduce duplication, and keep every repo check green.',
    'Performance':'This is a PERFORMANCE task: make it faster / lighter without changing behaviour. Avoid regressions, and say what you measured or expect to improve and why.'
  };
  var RQ_AREAS = ['Not sure','Home / Worklist','Dashboard & KPIs','Inventory (units)','Tenants','Match','Applications','Renovations / Maintenance Requests','RFQ / Contracts','Contractors','Contractor Portal','Inspections','Finance','Capital Projects','Email Intake','Community / Applicant Portal','Notifications (email & text)','AI Assistant','Help & Support','Settings','Admin control plane','Across the whole app'];
  var RQ_ROLES = ['Executive Director','Housing Manager','Housing Employee','Field Employee','Finance / CFO','Contractor','Community Member','Chief & Council'];
  var RQ_NOTIF = ['No alert','Email','Text','Email + Text'];
  var RQ_PRIS  = ['Urgent','High','Normal','Low'];
  // Reusable building blocks a request can lean on. The hint maps each to the
  // real component Claude should reuse, so the prompt steers toward existing code.
  var RQ_BLOCKS = ['Document Library','Form generator','Photo Library','Contract generation','Report / export','Email notification','Text (SMS) notification','Approval workflow','Map / location','AI assist'];
  var RQ_BLOCK_HINT = {
    'Document Library':'the shared DocLibrary component (per-entity file uploads)',
    'Form generator':'a data-entry form/modal in the app\'s existing style',
    'Photo Library':'photo uploads via DocLibrary (image category) / the unit-photo pattern',
    'Contract generation':'the jsPDF contract/agreement generator (like the RFQ contract / lease agreement)',
    'Report / export':'the shared Export dropdown (CSV/Excel) and the jsPDF+autotable report pattern',
    'Email notification':'the notifications.js EMAIL_EVENT_REGISTRY (add a registered event + notify helper; it auto-appears in Settings > Notifications for editing)',
    'Text (SMS) notification':'the SAME notifications.js EMAIL_EVENT_REGISTRY: mark the event smsCapable + add a short sms template, send via _sendEventSms. Gated by the SMS module + the per-event Text toggle + the recipient opting in (staff from Users, a tenant from their TIC Text Notifications, a contractor from their record)',
    'Approval workflow':'APPROVAL_AUTHORITY role-gating + a status chain',
    'Map / location':'the TIC map / Set Location & Photo (Leaflet) pattern',
    'AI assist':'the ai-chat Edge Function (draft/chat), role-gated'
  };
  var _rqTickets = [];

  function rqClean(s){ return (s || '').replace(/^\s+|\s+$/g, ''); }
  function rqFmtDue(v){
    if (!v) return '';
    var p = String(v).split('-'); if (p.length !== 3) return v;
    var d = new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
    if (isNaN(d.getTime())) return v;
    return d.toLocaleDateString(undefined, { month:'short', day:'numeric', year:'numeric' });
  }
  function rqNextNumber(){
    var m = 0;
    (_rqTickets || []).forEach(function(t){ var n = parseInt(String(t.number || '').replace(/\D/g, ''), 10) || 0; if (n > m) m = n; });
    return 'REQ-' + String(m + 1).padStart(3, '0');
  }

  // Assemble the optimized, ready-to-paste prompt from the answers.
  // Selection pills (chip buttons) that write to a hidden input, so rqReadForm
  // keeps reading g('rq_<name>') unchanged. pri=true tints Urgent/High.
  function rqPillStyle(){
    if (document.getElementById('rq-pill-style')) return;
    var s = document.createElement('style'); s.id = 'rq-pill-style';
    s.textContent = '.rqpill{display:inline-block;border:1.5px solid var(--hair,#e8e6df);background:var(--bg,#fafaf8);color:var(--ink);border-radius:999px;padding:6px 13px;font-size:13px;font-weight:500;cursor:pointer;font-family:inherit;transition:all .15s ease;}'
      + '.rqpill:hover{border-color:var(--accent);}'
      + '.rqpill.on{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600;}'
      + '.rqpill.on.urgent{background:#c23b4b;border-color:#c23b4b;}'
      + '.rqpill.on.high{background:#b9771a;border-color:#b9771a;}';
    document.head.appendChild(s);
  }
  function rqPillGroup(name, arr, sel, pri){
    var h = '<input type="hidden" id="rq_' + name + '" value="' + esc(sel) + '"/>';
    h += '<div class="rqpills" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">';
    h += arr.map(function(v){ var on = (v === sel); var extra = pri ? (' ' + v.toLowerCase()) : ''; return '<button type="button" class="rqpill' + (on ? ' on' + extra : '') + '" data-rqpill="' + name + '" data-v="' + esc(v) + '">' + esc(v) + '</button>'; }).join('');
    h += '</div>';
    return h;
  }
  // Multi-select pills (toggle any number on). Selection lives in the .on class;
  // rqReadForm collects [data-rqmulti="<name>"].on. Optional hints -> tooltips.
  function rqMultiPillGroup(name, arr, hints){
    return '<div class="rqpills" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">'
      + arr.map(function(v){ var t = (hints && hints[v]) ? (' title="' + esc(hints[v]) + '"') : ''; return '<button type="button" class="rqpill" data-rqmulti="' + name + '" data-v="' + esc(v) + '"' + t + '>' + esc(v) + '</button>'; }).join('')
      + '</div>';
  }

  function rqBuildPrompt(s, number){
    var L = [], id = number || 'REQ-###';
    L.push('[' + id + ' · ' + s.type + ' · Priority: ' + s.pri + ' · Area: ' + s.area + ']');
    L.push('');
    if (rqClean(s.title)) L.push('Title: ' + rqClean(s.title));
    L.push('');
    L.push('Context: This is the fnhub multi-tenant First Nations housing app (vanilla-JS single-page app + Supabase, deployed on Cloudflare). Please follow the conventions in CLAUDE.md. I am not a coder -- explain decisions in plain language, and if anything here is unclear or could be done more than one way, ask me before building.');
    L.push('');
    if (RQ_TYPE_NUDGE[s.type]){ L.push(RQ_TYPE_NUDGE[s.type]); L.push(''); }
    if (s.isCustom){ L.push('BUILD AS A PER-NATION CUSTOM MODULE' + (rqClean(s.customNation) ? (' for ' + rqClean(s.customNation)) : '') + ': a bespoke feature for ONE nation. Build it as a LICENSED optional module (use the custom_module scaffold -- custom.html / custom-init.js -- and the "Per-nation custom modules" recipe in CLAUDE.md): register a new module key, gate the feature behind moduleOn(\'<key>\'), and license it ONLY to this nation so it stays invisible/off for every other nation. Per-nation data rides housing_settings jsonb or a table run only on that nation\'s project.'); L.push(''); }
    L.push('What I want:'); L.push(rqClean(s.what) || '(describe what should happen)');
    if (rqClean(s.why)){ L.push(''); L.push('Why this matters (the problem to solve):'); L.push(rqClean(s.why)); }
    if (s.roles.length){ L.push(''); L.push('Who uses it / who should see it: ' + s.roles.join(', ') + '. Gate access and visibility by role where it matters.'); }
    if (s.blocks && s.blocks.length){ L.push(''); L.push('Reuse these existing building blocks where possible (do not reinvent them):'); s.blocks.forEach(function(b){ L.push('- ' + b + ' -- ' + (RQ_BLOCK_HINT[b] || b) + '.'); }); }
    if (rqClean(s.example)){ L.push(''); L.push('Example walkthrough:'); L.push(rqClean(s.example)); }
    if (s.notify !== 'No alert'){ var who = rqClean(s.notifyWho); L.push(''); L.push('Notifications: send by ' + s.notify.toLowerCase() + (who ? (' to ' + who) : '') + '. Make the recipients/role configurable, defaulting to the Housing Manager unless I said otherwise.'); }
    if (rqClean(s.rules)){ L.push(''); L.push('Rules & limits:'); L.push(rqClean(s.rules)); }
    if (rqClean(s.avoid)){ L.push(''); L.push('Must NOT do / must not break:'); L.push(rqClean(s.avoid)); }
    if (s.due){ L.push(''); L.push('Needed by: ' + rqFmtDue(s.due) + '.'); }
    L.push(''); L.push('Done when:');
    L.push('- It does what is described above and reads clearly to the people who use it.');
    if (s.roles.length) L.push('- Only the right people see/use it -- gated by role (' + s.roles.join(', ') + ').');
    if (s.notify !== 'No alert') L.push('- The alert reaches the right people by ' + s.notify.toLowerCase() + ', and can be turned on/off / configured.');
    if (s.isCustom) L.push('- It is a gated module licensed only to the intended nation, and invisible/off for every other nation.');
    L.push('- It follows CLAUDE.md conventions and the multi-tenant rule (no hard-coded nation names).');
    L.push('- Nothing else in the app breaks; it still works on a phone.');
    L.push('');
    L.push('When it is ready, put it up as a pull request and tell me in plain language what to review and any setup I need to do (migrations, settings, secrets). If you need a decision from me, ask first rather than guessing.');
    return L.join('\n');
  }

  function rqReadForm(){
    var g = function(id){ var el = document.getElementById(id); return el ? el.value : ''; };
    var roles = []; Array.prototype.forEach.call(document.querySelectorAll('[data-rqmulti="roles"].on'), function(p){ roles.push(p.getAttribute('data-v')); });
    var blocks = []; Array.prototype.forEach.call(document.querySelectorAll('[data-rqmulti="blocks"].on'), function(p){ blocks.push(p.getAttribute('data-v')); });
    var customEl = document.getElementById('rq_custom');
    return { type:g('rq_type') || RQ_TYPES[0], title:g('rq_title'), area:g('rq_area') || 'Not sure', roles:roles, blocks:blocks,
      isCustom: !!(customEl && customEl.checked), customNation:g('rq_custom_nation'),
      what:g('rq_what'), why:g('rq_why'), example:g('rq_example'), notify:g('rq_notify') || 'No alert',
      notifyWho:g('rq_notifywho'), rules:g('rq_rules'), avoid:g('rq_avoid'), pri:g('rq_pri') || 'Normal', due:g('rq_due') };
  }
  function rqUpdatePreview(){
    var pre = document.getElementById('rq_out'); if (!pre) return;
    var s = rqReadForm();
    var has = rqClean(s.what) || rqClean(s.title);
    pre.textContent = has ? rqBuildPrompt(s, rqNextNumber()) : 'Fill in the questions and your prompt will build here.';
  }
  function rqPill(st){ var map = { 'new':'provisioning', 'building':'active', 'done':'suspended' }; return '<span class="pill ' + (map[st] || 'provisioning') + '">' + esc(st === 'building' ? 'in progress' : (st || 'new')) + '</span>'; }

  // ===== Admin assistant (Dashboard -> Assistant) ===========================
  // A super-admin help chat for the control plane, backed by the platform-assist
  // Edge Function (Claude; super-admin-gated; help-only, no data tools, cannot
  // see nation data or change anything). Lazy-rendered when the tab opens.
  window._asstHistory = window._asstHistory || [];
  // Minimal, XSS-safe markdown for assistant replies: escape first, then only
  // introduce <strong>, <ol>/<ul>/<li> and paragraph <div>s. Nothing raw from
  // the model reaches the DOM.
  function _asstMd(text){
    var s = esc(String(text || ''));
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    var out = [], list = null;
    function close(){ if(list){ out.push('</' + list + '>'); list = null; } }
    s.split('\n').forEach(function(ln){
      var t = ln.replace(/\s+$/, ''), tr = t.trim();
      var ol = /^\d+\.\s+(.*)$/.exec(tr), ul = /^[-*]\s+(.*)$/.exec(tr);
      if(ol){ if(list !== 'ol'){ close(); out.push('<ol>'); list = 'ol'; } out.push('<li>' + ol[1] + '</li>'); }
      else if(ul){ if(list !== 'ul'){ close(); out.push('<ul>'); list = 'ul'; } out.push('<li>' + ul[1] + '</li>'); }
      else if(tr === ''){ close(); }
      else { close(); out.push('<p>' + t + '</p>'); }
    });
    close();
    return out.join('');
  }
  function _asstRenderLog(){
    var log = document.getElementById('asst-log'); if(!log) return;
    var ex = document.getElementById('asst-ex');
    if(!window._asstHistory.length){
      log.innerHTML = '<div class="asst-empty">Ask me how to do something in the control plane and I will point you to the right tab and the steps.</div>';
      if(ex) ex.style.display = '';
      return;
    }
    if(ex) ex.style.display = 'none';
    log.innerHTML = window._asstHistory.map(function(m){
      var me = m.role === 'user';
      return '<div class="asst-msg ' + (me ? 'me' : 'bot') + '">' + (me ? esc(m.text) : _asstMd(m.text)) + '</div>';
    }).join('') + (window._asstPending ? '<div class="asst-think">thinking&hellip;</div>' : '');
    log.scrollTop = log.scrollHeight;
  }
  async function _asstSend(){
    var input = document.getElementById('asst-input');
    var msg = input ? String(input.value || '').trim() : '';
    if(!msg || window._asstPending) return;
    if(input) input.value = '';
    window._asstHistory.push({ role:'user', text:msg });
    window._asstPending = true; _asstRenderLog();
    try {
      var r = await afetch(PBASE + '/functions/v1/platform-assist', {
        method:'POST',
        headers:{ apikey:ANON, Authorization:'Bearer ' + getAT(), 'Content-Type':'application/json' },
        body: JSON.stringify({ message: msg, history: window._asstHistory.slice(0, -1).slice(-16) })
      });
      var d = await r.json().catch(function(){ return {}; });
      var reply = (d && d.reply) ? d.reply : (d && d.error ? ('Could not answer: ' + d.error) : 'No response.');
      window._asstHistory.push({ role:'assistant', text: reply });
    } catch(e){
      window._asstHistory.push({ role:'assistant', text:'The assistant is unavailable right now (network error).' });
    }
    window._asstPending = false; _asstRenderLog();
  }
  // Floating launcher (bottom-right) + chat popover, injected into <body> so it
  // survives dashboard re-renders. Idempotent; removed on sign-out.
  window._asstEnsureFab = function(){
    if(document.getElementById('asst-fab-wrap')) return;
    var examples = ['Provision a new nation','Turn on text notifications for a nation','Run a migration across every nation','Where do I set the AI Assistant key?','How does reseller commission work?'];
    var spark = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l1.7 4.6L18 9l-4.3 1.4L12 15l-1.7-4.6L6 9l4.3-1.4z"/><path d="M18.5 14.5l.7 1.9 1.8.7-1.8.7-.7 1.9-.7-1.9-1.8-.7 1.8-.7z"/></svg>';
    var wrap = document.createElement('div');
    wrap.id = 'asst-fab-wrap';
    wrap.innerHTML =
        '<div id="asst-pop" class="asst-pop" hidden>'
      +   '<div class="asst-pop-hd"><span class="asst-pop-ttl">' + spark + ' Admin assistant</span>'
      +     '<button id="asst-close" class="asst-x" type="button" aria-label="Close">&times;</button></div>'
      +   '<div id="asst-log" class="asst-log"></div>'
      +   '<div id="asst-ex" class="asst-ex">'
      +     examples.map(function(x){ return '<button class="asst-chip" type="button" data-asst-ex="' + esc(x) + '">' + esc(x) + '</button>'; }).join('')
      +   '</div>'
      +   '<div class="asst-row">'
      +     '<textarea id="asst-input" class="asst-input" rows="1" placeholder="Ask about the control plane…"></textarea>'
      +     '<button id="asst-send" class="asst-sendbtn" type="button" aria-label="Send">'
      +       '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12l16-8-6 16-3-7z"/></svg></button>'
      +   '</div>'
      +   '<div class="asst-foot">Help only &mdash; it cannot see nation data or change anything. For a bug or feature, use the Requests tab.</div>'
      + '</div>'
      + '<button id="asst-fab" class="asst-fab" type="button" aria-label="Open admin assistant">' + spark + '</button>';
    document.body.appendChild(wrap);
    var pop = document.getElementById('asst-pop');
    var fab = document.getElementById('asst-fab');
    function toggle(open){
      var show = (open == null) ? pop.hasAttribute('hidden') : open;
      if(show){ pop.removeAttribute('hidden'); fab.classList.add('on'); var i = document.getElementById('asst-input'); if(i) i.focus(); }
      else { pop.setAttribute('hidden', ''); fab.classList.remove('on'); }
    }
    fab.addEventListener('click', function(){ toggle(); });
    document.getElementById('asst-close').addEventListener('click', function(){ toggle(false); });
    document.getElementById('asst-send').addEventListener('click', function(){ _asstSend(); });
    var input = document.getElementById('asst-input');
    if(input) input.addEventListener('keydown', function(e){ if(e.key === 'Enter' && !e.shiftKey){ e.preventDefault(); _asstSend(); } });
    var ex = document.getElementById('asst-ex');
    if(ex) ex.addEventListener('click', function(e){ var b = e.target.closest('[data-asst-ex]'); if(!b) return; var i = document.getElementById('asst-input'); if(i){ i.value = b.getAttribute('data-asst-ex'); i.focus(); _asstSend(); } });
    _asstRenderLog();
  };
  window._asstRemoveFab = function(){ var w = document.getElementById('asst-fab-wrap'); if(w) w.remove(); };

  window.renderBuildTickets = async function(){
    var root = document.getElementById('rq-root'); if (!root) return;
    root.innerHTML = '<p class="sub" style="margin-top:14px;">Loading&hellip;</p>';
    var r = await api('GET', '/platform_build_tickets?select=*&order=created_at.desc&limit=300');
    if (!r.ok){
      var hint = (r.status === 404 || r.status === 400)
        ? 'Run <code>supabase/platform/build_tickets.sql</code> in the platform SQL Editor to create the requests table, then reload.'
        : 'HTTP ' + r.status + ' reading requests.';
      root.innerHTML = '<div class="card"><h3>Requests</h3><p class="sub" style="margin-top:4px;">' + hint + '</p></div>';
      return;
    }
    _rqTickets = await r.json().catch(function(){ return []; });
    // Populate nations for the custom-module nation picker if this tab was
    // opened before the overview loaded them.
    if (!(_nations && _nations.length)){
      try { var nr = await api('GET', '/nations?select=id,subdomain,display_name,short&order=display_name.asc'); if (nr.ok){ _nations = await nr.json().catch(function(){ return []; }); } } catch (e) {}
    }
    rqPaint();
  };

  function rqNationList(){
    return (_nations || []).map(function(n){ return rqClean(n.display_name || n.short || n.subdomain); })
      .filter(function(v){ return !!v; })
      .sort(function(a, b){ return a.toLowerCase() < b.toLowerCase() ? -1 : 1; });
  }
  function rqPaint(){
    var root = document.getElementById('rq-root'); if (!root) return;
    rqPillStyle();
    var opts = function(arr, sel){ return arr.map(function(a){ return '<option' + (a === sel ? ' selected' : '') + '>' + esc(a) + '</option>'; }).join(''); };
    var ta = 'style="width:100%;box-sizing:border-box;resize:vertical;font-family:inherit;font-size:14px;padding:9px 11px;border:1.5px solid var(--input-border);border-radius:8px;background:var(--surface);color:var(--ink);"';
    var optc = ' <span style="color:var(--muted);font-weight:400;">(optional)</span>';
    // Field cells for a 2-column form grid: full() spans both columns, cell()
    // takes one. Keeps the form roughly as tall as the sticky preview rail
    // beside it, so there's no big empty column on the right.
    var full = function(inner){ return '<div style="grid-column:1/-1;">' + inner + '</div>'; };
    var cell = function(inner){ return '<div style="min-width:0;">' + inner + '</div>'; };

    var customBox = '<div style="border:1.5px solid var(--hair);border-radius:9px;padding:10px 12px;background:var(--accent-light);">'
      +   '<label style="display:flex;align-items:center;gap:8px;font-weight:600;margin:0;"><input type="checkbox" id="rq_custom" style="width:auto;"/> Custom feature for ONE nation (licensed module)</label>'
      +   '<div id="rq_custom_wrap" style="display:none;margin-top:8px;">'
      +     '<input type="hidden" id="rq_custom_nation" value=""/>'
      +     '<input id="rq_custom_nation_search" autocomplete="off" placeholder="Search nations&hellip;"/>'
      +     '<div id="rq_custom_nation_chosen" class="sub" style="margin:6px 0 0;font-size:12px;display:none;"></div>'
      +     '<div id="rq_custom_nation_list" style="max-height:150px;overflow:auto;border:1.5px solid var(--hair);border-radius:8px;margin-top:6px;background:var(--surface);"></div>'
      +   '</div>'
      +   '<div class="sub" style="margin:6px 0 0;font-size:11px;">Ticking this tells Claude to build it as a per-nation module, gated and licensed only to that nation (invisible to everyone else).</div>'
      + '</div>';

    var form = '<div class="card">'
      + '<h3>New request</h3>'
      + '<p class="sub" style="margin:2px 0 12px;">Answer in plain language &mdash; the finished prompt builds below as you go. Then copy it to Claude, or save it to the queue.</p>'
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:2px 20px;align-items:start;">'
      +   full('<label>Type</label>' + rqPillGroup('type', RQ_TYPES, 'New feature', false))
      +   full('<label>Short title</label><input id="rq_title" placeholder="e.g. Text the manager when a contractor sends an invoice"/>')
      +   cell('<label>Which part of the app?</label><select id="rq_area">' + opts(RQ_AREAS, 'Not sure') + '</select>')
      +   cell('<label>Needed by' + optc + '</label><input type="date" id="rq_due"/>')
      +   full('<label>Who uses it / should see it?</label>' + rqMultiPillGroup('roles', RQ_ROLES))
      +   full('<label>Building blocks it should reuse' + optc + '</label>' + rqMultiPillGroup('blocks', RQ_BLOCKS, RQ_BLOCK_HINT))
      +   full(customBox)
      +   full('<label>What do you want to happen?</label><textarea id="rq_what" rows="4" ' + ta + ' placeholder="Describe it the way you would to a coworker..."></textarea>')
      +   cell('<label>Why does it matter?' + optc + '</label><textarea id="rq_why" rows="3" ' + ta + '></textarea>')
      +   cell('<label>Walk through a real example <span style="color:var(--muted);font-weight:400;">(recommended)</span></label><textarea id="rq_example" rows="3" ' + ta + ' placeholder="First this happens, then that..."></textarea>')
      +   cell('<label>Should it notify anyone?</label>' + rqPillGroup('notify', RQ_NOTIF, 'No alert', false) + '<div id="rq_notifywho_wrap" style="display:none;margin-top:4px;"><input id="rq_notifywho" placeholder="Who gets the alert? e.g. Housing Manager"/></div>')
      +   cell('<label>Priority</label>' + rqPillGroup('pri', RQ_PRIS, 'Normal', true))
      +   cell('<label>Rules &amp; limits' + optc + '</label><textarea id="rq_rules" rows="2" ' + ta + '></textarea>')
      +   cell('<label>Anything it must NOT break?' + optc + '</label><textarea id="rq_avoid" rows="2" ' + ta + '></textarea>')
      + '</div>'
      + '</div>';

    var preview = '<div class="card">'
      + '<h3>Finished prompt</h3>'
      + '<pre id="rq_out" style="white-space:pre-wrap;word-wrap:break-word;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.55;color:var(--ink);background:var(--bg);border:1.5px solid var(--hair);border-radius:10px;padding:14px;min-height:140px;max-height:48vh;overflow:auto;margin:0 0 12px;">Fill in the questions and your prompt will build here.</pre>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">'
      +   '<button class="btn" type="button" id="rq_copy">Copy prompt</button>'
      +   '<button class="btn ghost" type="button" id="rq_save">Save to queue</button>'
      +   '<button class="btn ghost" type="button" id="rq_clear">Clear</button>'
      +   '<span class="sub" style="font-size:11px;margin-left:auto;">Screenshots help &mdash; attach them in chat after you paste.</span>'
      + '</div>'
      + '</div>';

    var listRows = (_rqTickets || []).map(function(t){
      var meta = esc(t.req_type || '') + ' · ' + esc(t.area || '') + ' · ' + esc(t.priority || 'Normal')
        + (t.is_custom ? (' · custom' + (t.custom_nation ? (' (' + esc(t.custom_nation) + ')') : '')) : '')
        + ((t.blocks && t.blocks.length) ? (' · ' + t.blocks.length + ' block' + (t.blocks.length > 1 ? 's' : '')) : '')
        + (t.due_date ? (' · due ' + esc(rqFmtDue(t.due_date))) : '') + ' · ' + esc(timeAgo(t.created_at));
      var st = t.status || 'new';
      var cyc = st === 'new' ? '<button class="btn sm ghost" type="button" data-rq="start" data-id="' + esc(t.id) + '">Start</button>'
              : st === 'building' ? '<button class="btn sm ghost" type="button" data-rq="done" data-id="' + esc(t.id) + '">Mark done</button>'
              : '<button class="btn sm ghost" type="button" data-rq="reopen" data-id="' + esc(t.id) + '">Reopen</button>';
      return '<tr>'
        + '<td style="white-space:nowrap;font-weight:700;">' + esc(t.number || '') + '</td>'
        + '<td><div style="font-weight:600;">' + esc(t.title || '(untitled)') + '</div><div style="font-size:11px;color:var(--muted);">' + meta + '</div></td>'
        + '<td>' + rqPill(st) + '</td>'
        + '<td><div class="row-actions" style="display:flex;gap:5px;flex-wrap:wrap;">'
        +   '<button class="btn sm" type="button" data-rq="copy" data-id="' + esc(t.id) + '">Copy</button>' + cyc
        +   '<button class="btn sm ghost" type="button" data-rq="del" data-id="' + esc(t.id) + '">Delete</button>'
        + '</div></td></tr>';
    }).join('');
    var nNew = (_rqTickets || []).filter(function(t){ return (t.status || 'new') === 'new'; }).length;
    var nBld = (_rqTickets || []).filter(function(t){ return t.status === 'building'; }).length;
    var nDone = (_rqTickets || []).filter(function(t){ return t.status === 'done'; }).length;
    // Queue status strip (top of the tab) — quick counts + Refresh.
    var countBlock = function(n, l){ return '<div><div style="font-size:22px;font-weight:700;line-height:1;">' + n + '</div><div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.4px;margin-top:3px;">' + l + '</div></div>'; };
    var kpiStrip = '<div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">'
      + '<div style="display:flex;gap:28px;flex-wrap:wrap;">' + countBlock(nNew, 'New') + countBlock(nBld, 'In progress') + countBlock(nDone, 'Done') + '</div>'
      + '<button class="btn sm ghost" type="button" id="rq_refresh">&#8635; Refresh</button>'
      + '</div>';
    // Saved requests table (bottom of the tab).
    var savedCard = '<div class="card"><h3>Saved requests</h3>'
      + (listRows ? '<div style="overflow-x:auto;"><table><thead><tr><th>#</th><th>Request</th><th>Status</th><th></th></tr></thead><tbody>' + listRows + '</tbody></table></div>' : '<p class="sub" style="margin-top:4px;">No saved requests yet.</p>')
      + '</div>';

    // Linear top-to-bottom flow: status -> form -> finished prompt + actions -> saved list.
    root.innerHTML = kpiStrip + form + preview + savedCard;

    // Wire (assign onX so repeated paints don't stack listeners).
    root.oninput = rqUpdatePreview;
    root.onchange = rqUpdatePreview;
    document.getElementById('rq_copy').onclick = function(){ var s = rqReadForm(); rqCopy(rqBuildPrompt(s, rqNextNumber()), 'Prompt copied'); };
    document.getElementById('rq_clear').onclick = function(){ rqPaint(); };
    document.getElementById('rq_save').onclick = rqSave;
    document.getElementById('rq_refresh').onclick = function(){ window.renderBuildTickets(); };
    Array.prototype.forEach.call(root.querySelectorAll('[data-rq]'), function(b){
      b.onclick = function(){ rqRowAction(b.getAttribute('data-rq'), b.getAttribute('data-id')); };
    });

    // Selection pills -> write the chosen value into the hidden input, flip the
    // active class within the group, and refresh the live prompt preview.
    Array.prototype.forEach.call(root.querySelectorAll('[data-rqpill]'), function(b){
      b.onclick = function(){
        var name = b.getAttribute('data-rqpill'), v = b.getAttribute('data-v');
        var hid = document.getElementById('rq_' + name); if (hid) hid.value = v;
        var pri = (name === 'pri');
        Array.prototype.forEach.call(root.querySelectorAll('[data-rqpill="' + name + '"]'), function(o){
          o.className = 'rqpill' + (o === b ? (' on' + (pri ? (' ' + v.toLowerCase()) : '')) : '');
        });
        // The "who gets the alert" field only matters once a channel is picked.
        if (name === 'notify'){ var ww = document.getElementById('rq_notifywho_wrap'); if (ww) ww.style.display = (v === 'No alert') ? 'none' : 'block'; }
        rqUpdatePreview();
      };
    });

    // Multi-select pills (roles / building blocks) — toggle any number on.
    Array.prototype.forEach.call(root.querySelectorAll('[data-rqmulti]'), function(b){
      b.onclick = function(){ b.classList.toggle('on'); rqUpdatePreview(); };
    });

    // Custom-for-one-nation: reveal the nation picker only when ticked.
    var cbCustom = document.getElementById('rq_custom');
    var customWrap = document.getElementById('rq_custom_wrap');
    if (cbCustom && customWrap){
      cbCustom.onchange = function(){
        customWrap.style.display = cbCustom.checked ? 'block' : 'none';
        if (cbCustom.checked) rqRenderNationList('');
        rqUpdatePreview();
      };
    }
    // Nation search: filter the list as you type.
    var natSearch = document.getElementById('rq_custom_nation_search');
    if (natSearch) natSearch.oninput = function(){ rqRenderNationList(natSearch.value); };
    rqRenderNationList('');

    rqUpdatePreview();
  }

  // Render the searchable nation list (all nations top-level, filtered by query).
  function rqRenderNationList(q){
    var list = document.getElementById('rq_custom_nation_list'); if (!list) return;
    var hid = document.getElementById('rq_custom_nation');
    var chosen = hid ? hid.value : '';
    var all = rqNationList();
    var needle = rqClean(q).toLowerCase();
    var rows = all.filter(function(n){ return !needle || n.toLowerCase().indexOf(needle) !== -1; });
    if (!all.length){
      list.innerHTML = '<div class="sub" style="padding:8px 10px;font-size:12px;">No nations loaded yet. Type the nation name in the search box &mdash; it will still be saved on the request.</div>';
    } else if (!rows.length){
      list.innerHTML = '<div class="sub" style="padding:8px 10px;font-size:12px;">No match. The typed name will be saved as-is.</div>';
    } else {
      list.innerHTML = rows.map(function(n){
        var on = (n === chosen);
        return '<button type="button" data-nat="' + esc(n) + '" style="display:block;width:100%;text-align:left;border:0;border-bottom:1px solid var(--hair,#eef1f6);background:' + (on ? 'var(--accent,#2f6df6)' : 'transparent') + ';color:' + (on ? '#fff' : 'inherit') + ';padding:8px 11px;font:inherit;cursor:pointer;">' + (on ? '&#10003; ' : '') + esc(n) + '</button>';
      }).join('');
    }
    // Free-typed value (not in the list) is still honoured.
    if (hid && needle && all.indexOf(rqClean(q)) === -1 && rows.indexOf(rqClean(q)) === -1){ hid.value = rqClean(q); }
    Array.prototype.forEach.call(list.querySelectorAll('[data-nat]'), function(b){
      b.onclick = function(){ rqPickNation(b.getAttribute('data-nat')); };
    });
    rqSyncNationChosen();
  }
  function rqPickNation(name){
    var hid = document.getElementById('rq_custom_nation'); if (hid) hid.value = name;
    var s = document.getElementById('rq_custom_nation_search'); if (s) s.value = '';
    rqRenderNationList('');
    rqUpdatePreview();
  }
  function rqSyncNationChosen(){
    var hid = document.getElementById('rq_custom_nation');
    var box = document.getElementById('rq_custom_nation_chosen'); if (!box) return;
    var v = hid ? rqClean(hid.value) : '';
    if (v){ box.style.display = 'block'; box.innerHTML = 'Selected nation: <b>' + esc(v) + '</b>'; }
    else { box.style.display = 'none'; box.innerHTML = ''; }
  }

  function rqCopy(txt, okMsg){
    function fb(){ try { var t = document.createElement('textarea'); t.value = txt; t.style.position = 'fixed'; t.style.opacity = '0'; document.body.appendChild(t); t.select(); document.execCommand('copy'); document.body.removeChild(t); adminToast(okMsg); } catch(e){ adminToast('Select the text to copy it.'); } }
    try { if (navigator.clipboard && navigator.clipboard.writeText){ navigator.clipboard.writeText(txt).then(function(){ adminToast(okMsg); }, fb); } else fb(); } catch(e){ fb(); }
  }

  async function rqSave(){
    var s = rqReadForm();
    if (!rqClean(s.what) && !rqClean(s.title)){ adminToast('Add a title or describe what you want first.'); return; }
    var number = rqNextNumber();
    var row = { number:number, title:rqClean(s.title), req_type:s.type, area:s.area, roles:s.roles,
      blocks:s.blocks, is_custom:!!s.isCustom, custom_nation:(rqClean(s.customNation) || null),
      what:rqClean(s.what), why:rqClean(s.why), example:rqClean(s.example), notify:s.notify, notify_who:rqClean(s.notifyWho),
      rules:rqClean(s.rules), avoid:rqClean(s.avoid), priority:s.pri, due_date:(s.due || null), status:'new',
      prompt:rqBuildPrompt(s, number), created_by:(typeof jwtEmail === 'function' ? jwtEmail() : null) };
    var r = await api('POST', '/platform_build_tickets', row, 'return=minimal');
    if (!r.ok){ var d = await r.text().catch(function(){ return ''; }); adminToast('Could not save (' + r.status + ').'); console.warn('[requests] save failed', d); return; }
    adminToast('Saved ' + number);
    await window.renderBuildTickets();
  }

  async function rqRowAction(act, id){
    var t = (_rqTickets || []).filter(function(x){ return String(x.id) === String(id); })[0]; if (!t) return;
    if (act === 'copy'){
      var p = t.prompt || rqBuildPrompt({ type:t.req_type, title:t.title, area:t.area, roles:(t.roles || []),
        blocks:(t.blocks || []), isCustom:!!t.is_custom, customNation:t.custom_nation,
        what:t.what, why:t.why, example:t.example, notify:t.notify, notifyWho:t.notify_who, rules:t.rules,
        avoid:t.avoid, pri:t.priority, due:t.due_date }, t.number);
      rqCopy(p, 'Copied ' + (t.number || '')); return;
    }
    if (act === 'del'){
      var ok = await dlgConfirm('Delete ' + (t.number || 'this request') + '? This cannot be undone.', { title:'Delete request', okText:'Delete' });
      if (!ok) return;
      var rd = await api('DELETE', '/platform_build_tickets?id=eq.' + encodeURIComponent(id), null, 'return=minimal');
      if (!rd.ok){ adminToast('Delete failed (' + rd.status + ').'); return; }
      adminToast('Deleted'); await window.renderBuildTickets(); return;
    }
    var map = { start:'building', done:'done', reopen:'new' };
    var next = map[act]; if (!next) return;
    var rp = await api('PATCH', '/platform_build_tickets?id=eq.' + encodeURIComponent(id), { status:next, updated_at:new Date().toISOString() }, 'return=minimal');
    if (!rp.ok){ adminToast('Update failed (' + rp.status + ').'); return; }
    adminToast(next === 'building' ? 'Started' : next === 'done' ? 'Marked done' : 'Reopened');
    await window.renderBuildTickets();
  }

  window.saveNationConfig = async function(id){
    var get = function(x){ return (document.getElementById(x) || {}).value || ''; };
    var name = get('cn-name').trim(), short = get('cn-short').trim();
    if (!name || !short){ setMsg('cn-msg','Display name and short code are required.'); return; }
    // NOTE: modules_licensed is intentionally NOT written here. Licensing is now
    // managed live by the per-module ON/OFF toggle (toggleNationModule), which
    // PATCHes modules_licensed itself. Omitting it from this patch leaves the
    // stored value untouched -- writing it from a now-empty checkbox set would
    // wipe every nation's licensing.
    // Email delivery config -> nations.email jsonb (published via
    // nations_public). Saved null when untouched (graph default + all blank)
    // so nations that never configured email keep a clean row.
    var emProvider = get('cn-em-provider') || 'graph';
    var emFrom     = get('cn-em-from').trim();
    var emFromName = get('cn-em-from-name').trim();
    var emReply    = get('cn-em-reply').trim();
    var emailCfg = (emProvider === 'graph' && !emFrom && !emFromName && !emReply)
      ? null
      : { provider: emProvider, from: emFrom || null, from_name: emFromName || null, reply_to: emReply || null };
    var patch = {
      display_name: name, short: short,
      primary_color: get('cn-color').trim() || null,
      logo: get('cn-logo') || null,
      email_domain:  get('cn-domain').trim() || null,
      housing_email: get('cn-housing').trim() || null,
      supabase_url:  get('cn-url').trim() || null,
      supabase_anon: get('cn-anon').trim() || null,
      credentials_note: get('cn-cred').trim() || null,
      email: emailCfg,
      status: get('cn-status') || 'provisioning',
      onboarding_status: get('cn-onboarding') || 'not_started',
      updated_at: new Date().toISOString()
    };
    var btn = document.getElementById('cn-save'); if (btn){ btn.disabled = true; btn.textContent = 'Saving...'; }
    var r = await api('PATCH', '/nations?id=eq.' + encodeURIComponent(id), patch, 'return=minimal');
    // onboarding_status is a newer column; if its migration hasn't been run yet,
    // drop just that field and retry so the rest of the config still saves.
    if (!r.ok){
      var t0 = await r.text().catch(function(){ return ''; });
      if (/onboarding_status/.test(t0)){
        delete patch.onboarding_status;
        r = await api('PATCH', '/nations?id=eq.' + encodeURIComponent(id), patch, 'return=minimal');
        if (r.ok){ adminToast('Saved. Run nation_onboarding_status.sql on the platform project to store the onboarding stage.'); await audit('nation_configured', id, name); showDashboard(); return; }
      } else {
        setMsg('cn-msg','Could not save: ' + t0); if (btn){ btn.disabled = false; btn.textContent = 'Save changes'; } return;
      }
    }
    if (r.ok){ await audit('nation_configured', id, name); adminToast('Saved.'); showDashboard(); }
    else { var t = await r.text(); setMsg('cn-msg','Could not save: ' + t); if (btn){ btn.disabled = false; btn.textContent = 'Save changes'; } }
  };

  // ---- Provision a nation (P4, assisted) -------------------------------------
  function provisionCard(){
    return '<div class="card"><h3>Provision a nation (assisted)</h3>'
      + '<p class="sub" style="margin:2px 0 8px;">Stand up a new nation on a Supabase project you already created: replay the bootstrap schema, create the storage bucket, seed the first ED, and register it. Needs the bootstrap schema file and the Management API token secret on the platform function.</p>'
      + '<button class="btn" type="button" data-act="provision">Start provisioning wizard</button></div>';
  }

  // https://<ref>.supabase.co -> <ref>, so the wizard can prefill Project ref
  // from the URL already stored on the registry row.
  // Copy a data-copy value to the clipboard with visible button feedback.
  // Clipboard API first; execCommand-on-a-temp-textarea as the fallback.
  window.copyTextBtn = function(btn){
    // Prefer the LIVE value of a referenced element (data-copy-el), so an
    // editable box's current text (incl. the user's edits) is copied; fall
    // back to the static data-copy snapshot.
    var text = '';
    var srcId = btn && btn.getAttribute('data-copy-el');
    if (srcId){ var srcEl = document.getElementById(srcId); if (srcEl) text = srcEl.value != null ? srcEl.value : (srcEl.textContent || ''); }
    if (!text) text = (btn && btn.getAttribute('data-copy')) || '';
    if (!text) return;
    function done(ok){
      if (!btn) return;
      var orig = btn.textContent;
      btn.textContent = ok ? 'Copied ✓' : 'Copy failed';
      setTimeout(function(){ btn.textContent = orig; }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(text).then(function(){ done(true); }, function(){ done(false); });
      return;
    }
    try {
      var ta = document.createElement('textarea');
      ta.value = text; ta.style.cssText = 'position:fixed;opacity:0;';
      document.body.appendChild(ta); ta.select();
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      done(ok);
    } catch(e){ done(false); }
  };

  function _refFromUrl(url){
    var m = /^https?:\/\/([a-z0-9-]+)\.supabase\.co/i.exec(String(url || '').trim());
    return m ? m[1] : '';
  }

  // showProvision(id?) -- with an id, prefills from the registry row and locks
  // the subdomain, so provisioning an ALREADY-REGISTERED nation (the normal
  // flow: register first, create the project, then provision) updates that row
  // instead of trying to mint a second one. provision-nation upserts on
  // subdomain, so re-running against an existing nation is safe.
  window.showProvision = async function(id){
    document.getElementById('btn_out').style.display = '';
    var n = id ? (_nations.filter(function(x){ return String(x.id) === String(id); })[0] || null) : null;
    // Defensive: if the cache missed, fetch before rendering rather than
    // falling back to a blank wizard (see the note in configureNation).
    if (id && !n){
      var rr = await api('GET', '/nations?select=*&id=eq.' + encodeURIComponent(id));
      var aa = rr.ok ? await rr.json().catch(function(){return[];}) : [];
      n = aa[0] || null;
      if (n) _nations = _nations.concat([n]);
    }
    var v = function(x){ return esc(x == null ? '' : x); };
    var g2 = 'display:grid;grid-template-columns:1fr 1fr;gap:10px;';
    var licensed = (n && n.modules_licensed) || null;
    var modChecks = MODULES.map(function(m){
      // Existing nation: mirror its licensing. New nation: all on by default,
      // matching the Add Nation card.
      var on = licensed ? !!licensed[m[0]] : true;
      return '<label style="display:inline-flex;align-items:center;gap:6px;font-weight:600;margin:0 12px 8px 0;"><input type="checkbox" class="pv-mod" value="' + m[0] + '" style="width:auto;"' + (on ? ' checked' : '') + '/> ' + esc(m[1]) + '</label>';
    }).join('');
    app.className = 'dash';   // keep the left rail visible on the provision wizard
    _view = 'provision';
    app.innerHTML = dashShell('<button class="btn sm ghost" type="button" data-act="' + (n ? 'configure' : 'home') + '"' + (n ? ' data-id="' + v(n.id) + '"' : '') + '>&larr; Back</button>'
      + '<h1 style="margin-top:12px;">' + (n ? 'Provision ' + v(n.display_name) : 'Provision a nation') + '</h1>'
      + '<p class="sub">Assisted: you created the Supabase project; this runs schema, bucket, first ED, and registry.</p>'
      + (n ? '<div class="msg ok" style="display:block;">Prefilled from the registry. The registry row for <code>' + v(n.subdomain) + '</code> will be updated, not duplicated.</div>' : '')
      + '<div class="card"><h3>Nation</h3>'
      +   '<div style="' + g2 + '"><div><label>Subdomain</label><input id="pv-sub" placeholder="listuguj" value="' + v(n && n.subdomain) + '"' + (n ? ' readonly style="background:var(--bg);color:var(--muted);"' : '') + '/></div><div><label>Short code</label><input id="pv-short" placeholder="LMG" value="' + v(n && n.short) + '"/></div></div>'
      +   '<label>Display name</label><input id="pv-name" placeholder="Listuguj Mi\'gmaq Government" value="' + v(n && n.display_name) + '"/>'
      +   '<div style="' + g2 + '"><div><label>Staff email domain</label><input id="pv-domain" placeholder="listuguj.ca" value="' + v(n && n.email_domain) + '"/></div><div><label>Primary color</label><input id="pv-color" placeholder="#2e5e4e" value="' + v(n && n.primary_color) + '"/></div></div>'
      +   '<label>Housing email</label><input id="pv-housing" placeholder="housing@listuguj.ca" value="' + v(n && n.housing_email) + '"/>'
      +   '<label style="margin-top:10px;">Licensed modules</label><div>' + modChecks + '</div>'
      + '</div>'
      + '<div class="card"><h3>Target Supabase project ' + extLink(LINKS.supaApi, 'Where to find these &rarr;') + '</h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">The new project you created (' + extLink(LINKS.supaNew, 'create one &rarr;') + '). All four values are on the project\'s <b>Settings &rarr; API</b> page. The service_role key is used once (bucket + ED) and never stored.</p>'
      +   '<div style="' + g2 + '">'
      +     '<div><label>Project ref</label><input id="pv-ref" placeholder="abcdefgh...ref" value="' + v(_refFromUrl(n && n.supabase_url)) + '" title="Supabase -> your project -> Settings -> General -> Reference ID. It is also the string in the dashboard URL: supabase.com/dashboard/project/<ref>"/>' + fieldHint('Settings &rarr; General &rarr; <b>Reference ID</b> (also the code in the dashboard URL).') + '</div>'
      +     '<div><label>Project URL</label><input id="pv-url" placeholder="https://&lt;ref&gt;.supabase.co" value="' + v(n && n.supabase_url) + '" title="Supabase -> Settings -> API -> Project URL (https://<ref>.supabase.co)"/>' + fieldHint('Settings &rarr; API &rarr; <b>Project URL</b>.') + '</div>'
      +   '</div>'
      +   '<label>Anon (publishable) key</label><input id="pv-anon" placeholder="eyJ..." value="' + v(n && n.supabase_anon) + '" title="Supabase -> Settings -> API -> Project API keys -> anon / public. Publishable; safe to store."/>' + fieldHint('Settings &rarr; API &rarr; Project API keys &rarr; <b>anon / public</b>. Publishable &mdash; safe to store.')
      +   '<label>Service role key (used once)</label><input id="pv-service" placeholder="eyJ... (service_role)" title="Supabase -> Settings -> API -> Project API keys -> service_role. SECRET. Used once here (bucket + first ED) and never stored."/>' + fieldHint('Settings &rarr; API &rarr; Project API keys &rarr; <b>service_role</b>. <b style="color:var(--danger);">Secret</b> &mdash; used once, never stored.')
      + '</div>'
      + '<div class="card"><h3>First ED</h3>'
      +   '<div style="' + g2 + '"><div><label>First ED email</label><input id="pv-ed-email" placeholder="ed@listuguj.ca"/></div><div><label>First ED name</label><input id="pv-ed-name" placeholder="Executive Director"/></div></div>'
      +   '<label>First ED password (optional)</label><input id="pv-ed-pass" placeholder="leave blank to auto-generate"/>'
      +   fieldHint('Creates the ED\'s actual sign-in on the new project. Leave blank and a strong password is generated and shown once in the result &mdash; hand it to the ED to change on first login.')
      + '</div>'
      + '<div class="card"><h3>Bootstrap schema <span style="font-weight:400;color:var(--muted);font-size:12px;">(optional)</span></h3>'
      +   '<p class="sub" style="margin:2px 0 8px;">Leave this empty &mdash; the function <b>auto-fetches</b> the current schema from the app repo. Only drop a file to pin a specific version.</p>'
      +   '<div id="pv-drop" style="border:2px dashed var(--hair);border-radius:10px;padding:16px;text-align:center;cursor:pointer;background:var(--bg);transition:border-color .15s, background .15s;">'
      +     '<div style="font-size:20px;line-height:1;margin-bottom:6px;pointer-events:none;">&#128228;</div>'
      +     '<div style="font-size:13px;color:var(--muted);pointer-events:none;">Optional &mdash; drag &amp; drop <code>schema.sql</code>, or <b style="color:var(--ink);">click to choose</b></div>'
      +     '<input id="pv-schema" type="file" accept=".sql,text/plain" style="display:none;" title="Optional. If empty, the current schema is auto-fetched from the repo."/>'
      +     '<div id="pv-schema-name" style="font-size:12px;font-weight:600;color:var(--ok);margin-top:8px;min-height:16px;"></div>'
      +   '</div>'
      + '</div>'
      + '<div class="msg" id="pv-msg"></div>'
      + '<button class="btn" id="pv-btn" type="button" data-act="run-provision">Provision nation</button>'
      + '<div id="pv-results" style="margin-top:14px;"></div>', 'provision');
    wireSchemaDropzone();
  };

  // Drag-and-drop + click-to-browse for the bootstrap schema file. The panel's
  // CSP has no inline handlers, and drag events can't be delegated, so this is
  // wired directly after showProvision paints. runProvision still reads
  // document.getElementById('pv-schema').files[0], so we assign the dropped
  // file back onto the hidden native input via a DataTransfer.
  function wireSchemaDropzone(){
    var dz = document.getElementById('pv-drop');
    var input = document.getElementById('pv-schema');
    var nameEl = document.getElementById('pv-schema-name');
    if (!dz || !input) return;
    function showName(){ if (nameEl) nameEl.textContent = (input.files && input.files[0]) ? ('✓ ' + input.files[0].name) : ''; }
    function hot(on){ dz.style.borderColor = on ? 'var(--accent)' : 'var(--hair)'; dz.style.background = on ? 'var(--accent-light)' : 'var(--bg)'; }
    input.addEventListener('change', showName);
    dz.addEventListener('click', function(){ input.click(); });
    ['dragenter','dragover'].forEach(function(ev){ dz.addEventListener(ev, function(e){ e.preventDefault(); e.stopPropagation(); hot(true); }); });
    ['dragleave','dragend'].forEach(function(ev){ dz.addEventListener(ev, function(e){ e.preventDefault(); e.stopPropagation(); hot(false); }); });
    dz.addEventListener('drop', function(e){
      e.preventDefault(); e.stopPropagation(); hot(false);
      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || !files.length) return;
      try { var dt = new DataTransfer(); dt.items.add(files[0]); input.files = dt.files; } catch(err){ /* older browsers: fall back to click */ }
      showName();
    });
  }

  window.runProvision = async function(){
    var get = function(x){ return (document.getElementById(x) || {}).value || ''; };
    var sub = get('pv-sub').trim().toLowerCase().replace(/[^a-z0-9-]/g, '');
    var name = get('pv-name').trim(), short = get('pv-short').trim();
    if (!sub || !name || !short){ setMsg('pv-msg', 'Subdomain, display name, and short code are required.'); return; }
    var mods = {};
    Array.prototype.forEach.call(document.querySelectorAll('.pv-mod'), function(c){ mods[c.value] = c.checked; });
    // Guard: refuse to target the control-plane project (a nation must go on its
    // own Supabase project). PBASE is the control-plane URL this panel talks to.
    var cpRef = String(PBASE || '').replace(/^https?:\/\//, '').split('.')[0];
    var tRef  = get('pv-ref').trim() || _refFromUrl(get('pv-url').trim());
    if (cpRef && tRef && tRef === cpRef){
      setMsg('pv-msg', 'That is the control-plane project (' + cpRef + '). Enter the NATION\'s own Supabase project URL/ref/keys instead.');
      return;
    }
    var schemaSql = '';
    var fileEl = document.getElementById('pv-schema');
    if (fileEl && fileEl.files && fileEl.files[0]) {
      try { schemaSql = await fileEl.files[0].text(); }
      catch (e){ setMsg('pv-msg', 'Could not read the schema file.'); return; }
    }
    var payload = {
      nation: { subdomain: sub, display_name: name, short: short,
                email_domain: get('pv-domain').trim() || null, housing_email: get('pv-housing').trim() || null,
                primary_color: get('pv-color').trim() || null, modules_licensed: mods },
      target: { ref: get('pv-ref').trim() || _refFromUrl(get('pv-url').trim()) || null, url: get('pv-url').trim() || null,
                anon: get('pv-anon').trim() || null, service_role: get('pv-service').trim() || null },
      first_ed: { email: get('pv-ed-email').trim() || null, name: get('pv-ed-name').trim() || null,
                  password: get('pv-ed-pass').trim() || null },
      schema_sql: schemaSql
    };
    var btn = document.getElementById('pv-btn'); if (btn){ btn.disabled = true; btn.textContent = 'Provisioning...'; }
    document.getElementById('pv-results').innerHTML = '<p class="sub">Running... this can take a minute.</p>';
    try {
      var r = await afetch(PBASE + '/functions/v1/provision-nation', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      var d = await r.json().catch(function(){ return {}; });
      if (!r.ok){
        setMsg('pv-msg', (d && d.error) ? ('Failed: ' + d.error) : ('Failed: HTTP ' + r.status));
        document.getElementById('pv-results').innerHTML = '';
      } else { renderProvisionResults(d); }
    } catch (e){ setMsg('pv-msg', 'Network error: ' + String(e).slice(0, 120)); document.getElementById('pv-results').innerHTML = ''; }
    if (btn){ btn.disabled = false; btn.textContent = 'Provision nation'; }
  };

  // Support impersonation (SUPER-ADMIN-PLAN 12.3): open a signed-in session on a
  // nation's app as "Platform Support" (super_user, expires end-of-day), audited
  // on both the control plane and the nation. Calls the platform enter-nation
  // function (super-admin JWT), which server-to-server calls the nation's
  // support-login function with the shared secret and returns a magic link.
  window.enterNation = async function(id){
    var n = _nations.filter(function(x){ return String(x.id) === String(id); })[0];
    if (!n){ dlgAlert('Nation not loaded.'); return; }
    if (!n.supabase_url){ dlgAlert('This nation has no Supabase project yet, so there is nothing to enter.'); return; }
    var ok = await dlgConfirm(
      'Open a SUPPORT SESSION on ' + esc(n.display_name) + ' (' + esc(n.subdomain) + '.fnhub.app)?\n\n'
      + 'You will be signed in as Platform Support with full (super_user) access to this nation\'s live data. '
      + 'This is logged on both the control plane and the nation, and the access lapses at end of day. '
      + 'Only enter with the nation\'s awareness.',
      { title: 'Enter nation for support', okText: 'Enter nation' });
    if (!ok) return;
    var r;
    try {
      r = await afetch(PBASE + '/functions/v1/enter-nation', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: n.subdomain })
      });
    } catch (e){ dlgAlert('Network error: ' + String(e).slice(0, 120)); return; }
    var d = await r.json().catch(function(){ return {}; });
    if (!r.ok || !d.action_link){
      var msg = d.message || d.error || ('HTTP ' + r.status);
      if (d.error === 'support_disabled') msg = esc(n.display_name) + ' has turned OFF platform support login. Ask the nation to re-enable it in Settings before you can enter.';
      else if (d.error === 'no_support_key') msg = 'No support key for this nation yet. Generate one in Dashboard → Config → Support login key, then set SUPPORT_LOGIN_PUBKEY on the nation project.';
      else if (d.error === 'pubkey_not_set') msg = 'This nation has no SUPPORT_LOGIN_PUBKEY set. Copy its public key (Dashboard → Config → Support login key) into the nation project\'s Edge Function secrets, then redeploy support-login.';
      dlgAlert('Could not enter: ' + msg, { title: 'Support login' });
      return;
    }
    // The action link is a one-time Supabase magic link that lands on the nation
    // app already signed in; open it in a new tab.
    window.open(d.action_link, '_blank', 'noopener');
    dlgAlert('A support session for ' + esc(n.display_name) + ' opened in a new tab (signed in as Platform Support; access ends '
      + esc(d.access_expires_at || 'today') + '). This was logged on both sides.', { title: 'Entered nation' });
  };

  // Support-login signing key (per-nation, asymmetric). The PRIVATE key stays in
  // the control-plane DB; the operator copies the PUBLIC key into the nation's
  // SUPPORT_LOGIN_PUBKEY secret. Generated server-side via gen-support-key.
  function _supportKeyPubBlock(jwk){
    var val = ''; try { val = JSON.stringify(jwk); } catch (e) { val = ''; }
    return '<label style="font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.5px;">Public key (SUPPORT_LOGIN_PUBKEY)</label>'
      + '<textarea id="cn-supportkey-jwk" readonly rows="3" style="width:100%;font-family:ui-monospace,Menlo,monospace;font-size:11px;background:var(--bg);color:var(--muted);border:1px solid var(--line);border-radius:8px;padding:8px;resize:vertical;box-sizing:border-box;">' + esc(val) + '</textarea>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;align-items:center;">'
      +   '<button class="btn sm ghost" type="button" data-act="supportkey-copy">Copy public key</button>'
      +   '<span class="sub" style="font-size:11px;">Paste as <code>SUPPORT_LOGIN_PUBKEY</code> in this nation\'s Settings &rarr; Edge Functions &rarr; Secrets, then (re)deploy <code>support-login</code>.</span>'
      + '</div>';
  }
  async function renderSupportKey(sub){
    var host = document.getElementById('cn-supportkey'); if (!host) return;
    var r = await api('GET', '/nation_support_keys_public?subdomain=eq.' + encodeURIComponent(sub) + '&select=public_jwk,created_at,algorithm&limit=1');
    var row = (r.ok ? await r.json().catch(function(){ return []; }) : [])[0] || null;
    if (row){
      host.innerHTML =
          '<div style="font-size:12px;margin-bottom:8px;"><span class="pill active">Key set</span> &middot; ' + esc(row.algorithm || 'ES256')
            + (row.created_at ? ' &middot; created ' + esc(timeAgo(row.created_at)) : '') + '</div>'
        + _supportKeyPubBlock(row.public_jwk)
        + '<div class="msg" id="cn-supportkey-msg"></div>'
        + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px;">'
        +   '<button class="btn sm ghost" type="button" data-act="supportkey-rotate" data-sub="' + esc(sub) + '">Rotate key</button>'
        + '</div>';
    } else {
      host.innerHTML =
          '<div style="font-size:12px;color:var(--muted);margin-bottom:8px;">No support key yet. Generate one, then set <code>SUPPORT_LOGIN_PUBKEY</code> on this nation\'s project.</div>'
        + '<div class="msg" id="cn-supportkey-msg"></div>'
        + '<button class="btn sm" type="button" data-act="supportkey-gen" data-sub="' + esc(sub) + '">Generate keypair</button>';
    }
  }
  window.genSupportKey = async function(sub, rotate){
    if (rotate){
      var ok = await dlgConfirm('Rotate the support key for ' + esc(sub) + '?\n\nThis generates a NEW keypair. The nation\'s CURRENT public key stops working immediately — support login fails for this nation until you copy the new public key into its SUPPORT_LOGIN_PUBKEY secret and redeploy support-login.', { title: 'Rotate support key', okText: 'Rotate key' });
      if (!ok) return;
    }
    setMsg('cn-supportkey-msg', rotate ? 'Rotating...' : 'Generating...', 'ok');
    var r;
    try {
      r = await afetch(PBASE + '/functions/v1/gen-support-key', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, rotate: !!rotate })
      });
    } catch (e){ setMsg('cn-supportkey-msg', 'Network error: ' + String(e).slice(0, 120)); return; }
    var d = await r.json().catch(function(){ return {}; });
    if (!r.ok || !d.public_jwk){ setMsg('cn-supportkey-msg', 'Failed: ' + (d.message || d.error || ('HTTP ' + r.status))); return; }
    await renderSupportKey(sub);
    setMsg('cn-supportkey-msg', (d.rotated ? 'Rotated' : 'Generated') + '. Copy the public key into the nation\'s SUPPORT_LOGIN_PUBKEY secret, then redeploy support-login.', 'ok');
  };

  // ---- Aggregated support inbox (Dashboard -> Support) -----------------------
  // Reads the control-plane `platform_support_tickets` table (super-admin RLS),
  // the mirror each nation's `support-forward` function pushes into. One cross-
  // nation worklist with platform-side triage (new -> open -> resolved).
  var _psTickets = [];
  var _psFilter = 'openish';   // openish (new+open) | new | resolved | all
  var PS_SRC = { staff:'Staff', member:'Member', contractor:'Contractor' };
  function psPill(st){
    var map = { 'new':'provisioning', 'open':'active', 'resolved':'suspended' };
    var cls = map[st] || 'provisioning';
    return '<span class="pill ' + cls + '">' + esc(st || 'new') + '</span>';
  }
  function psMatchesFilter(t){
    var st = t.platform_status || 'new';
    if (_psFilter === 'all') return true;
    if (_psFilter === 'openish') return st === 'new' || st === 'open';
    return st === _psFilter;
  }
  window.renderPlatformSupport = async function(){
    var root = document.getElementById('ps-root'); if (!root) return;
    root.innerHTML = '<p class="sub" style="margin-top:14px;">Loading support inbox...</p>';
    var r = await api('GET', '/platform_support_tickets?select=*&order=received_at.desc&limit=300');
    if (!r.ok){
      // 404 = the table isn't created yet on the platform project.
      var hint = (r.status === 404 || r.status === 400)
        ? 'Run <code>supabase/platform/support_inbox.sql</code> in the platform SQL Editor to create the inbox table, then deploy <code>platform-ticket-intake</code> and set the secrets (see Provision -> Support inbox setup).'
        : 'HTTP ' + r.status + ' reading the inbox.';
      root.innerHTML = '<div class="card"><h3>Support</h3><p class="sub" style="margin-top:4px;">' + hint + '</p></div>';
      return;
    }
    _psTickets = await r.json().catch(function(){ return []; });
    psPaint();
  };
  function psPaint(){
    var root = document.getElementById('ps-root'); if (!root) return;
    var all = _psTickets || [];
    var nNew = all.filter(function(t){ return (t.platform_status||'new') === 'new'; }).length;
    var nOpen = all.filter(function(t){ return (t.platform_status||'new') === 'open'; }).length;
    var nRes = all.filter(function(t){ return (t.platform_status||'new') === 'resolved'; }).length;
    var rowsData = all.filter(psMatchesFilter);
    var filt = function(k, l){ return '<option value="' + k + '"' + (_psFilter === k ? ' selected' : '') + '>' + l + '</option>'; };
    var rows = rowsData.length ? rowsData.map(function(t, i){
      var from = esc(t.reporter_name || t.reporter_email || '(unknown)');
      var src = PS_SRC[t.source] || esc(t.source || '');
      var st = t.platform_status || 'new';
      // The whole row opens the ticket (data-act=ps-view); triage (Start/Resolve/
      // Reopen) and reply all live inside the ticket view.
      return '<tr class="clickable" data-act="ps-view" data-id="' + esc(t.id) + '">'
        + '<td><div class="std-id"><div class="std-id-av' + (i % 2 ? ' alt' : '') + '">' + esc((from.replace(/[^A-Za-z0-9]/g,'')[0]) || '?') + '</div>'
        +   '<div style="min-width:0;"><div class="std-id-main">' + from + '</div>'
        +   '<div class="std-id-sub">' + src + (t.reporter_role ? (' &middot; ' + esc(t.reporter_role)) : '') + '</div></div></div></td>'
        + '<td>' + esc(t.nation_name || t.subdomain || '') + '</td>'
        + '<td>' + esc(t.category || '') + '</td>'
        + '<td style="max-width:220px;"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + esc(t.subject || '(no subject)') + '</div></td>'
        + '<td style="white-space:nowrap;color:var(--muted);font-size:12px;">' + esc(timeAgo(t.received_at)) + '</td>'
        + '<td>' + psPill(st) + '</td>'
        + '<td class="std-rowend"><span class="std-chev">&rsaquo;</span></td>'
        + '</tr>';
    }).join('') : '<tr><td colspan="7" class="empty">No tickets with this filter.</td></tr>';
    root.innerHTML =
      '<p class="sub" style="margin:0 0 12px;display:flex;align-items:center;gap:10px;flex-wrap:wrap;">Help requests and issue reports mirrored from every nation. Triage here is platform-side only and is never pushed back to the nation.'
      +   '<button class="btn sm ghost" type="button" data-act="ps-refresh" style="margin-left:auto;">&#8635; Refresh</button></p>'
      +   '<div class="dash-kpis" style="grid-template-columns:repeat(3,1fr);">'
      +     '<div class="dash-kpi"><div class="l">New</div><div class="v">' + nNew + '</div></div>'
      +     '<div class="dash-kpi"><div class="l">In progress</div><div class="v">' + nOpen + '</div></div>'
      +     '<div class="dash-kpi"><div class="l">Resolved</div><div class="v">' + nRes + '</div></div>'
      +   '</div>'
      +   '<label for="ps-filter" style="margin:4px 0 5px;">Show</label>'
      +   '<select id="ps-filter" style="max-width:260px;margin-bottom:12px;">' + filt('openish','Open (new + in progress)') + filt('new','New only') + filt('resolved','Resolved') + filt('all','All') + '</select>'
      +   '<div class="std-table-card"><div class="std-scroll"><table class="std-table"><thead><tr><th>From</th><th>Nation</th><th>Category</th><th>Subject</th><th>Received</th><th>Status</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';
    var sel = document.getElementById('ps-filter');
    if (sel) sel.addEventListener('change', function(){ _psFilter = sel.value || 'openish'; psPaint(); });
  }
  // Chat-style ticket view: a meta header, the thread (original report + each
  // staff reply as bubbles), and an inline reply box. Replies live in the
  // platform ticket's `replies` jsonb (support_replies.sql). Sending reopens the
  // view so the new message appears in the thread. Platform-side only -- this
  // never touches the nation's own copy of the ticket.
  // Human device line from a ticket's context. Uses the enriched fields the
  // support widget now captures; falls back to parsing the raw user agent for
  // tickets filed before that.
  function psDevice(c){
    c = c || {};
    // iPadOS reports itself as a Mac. Macs have no touch screen, so a "Mac"
    // ticket whose context says touch was available came from an iPad. This
    // also corrects older tickets (iPad audit L1), whose widget-computed
    // device_type/os said "Desktop / macOS".
    var ua = c.user_agent || '';
    var macTouch = (c.os === 'macOS' || (/Mac OS X/.test(ua) && !/iPhone|iPad|iPod/.test(ua)))
      && (c.touch === true || Number(c.touch_points) > 1);
    if (c.device_type || c.os || c.browser){
      var dt0 = macTouch ? 'Tablet' : c.device_type, os0 = macTouch ? 'iPadOS' : c.os;
      return [dt0, os0, c.browser].filter(Boolean).join(' · ') || 'unknown';
    }
    if (!ua) return 'unknown';
    var os = /Windows NT/.test(ua) ? 'Windows' : (/iPad/.test(ua) || macTouch) ? 'iPadOS'
      : /iPhone|iPod/.test(ua) ? 'iOS'
      : /Mac OS X/.test(ua) ? 'macOS' : /Android/.test(ua) ? 'Android'
      : /Linux/.test(ua) ? 'Linux' : 'Unknown OS';
    var br = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera'
      : /Chrome\//.test(ua) ? 'Chrome' : /Firefox\//.test(ua) ? 'Firefox'
      : /Safari/.test(ua) ? 'Safari' : 'Unknown browser';
    var dt = (/iPad|Tablet/i.test(ua) || macTouch || (/Android/.test(ua) && !/Mobile/.test(ua))) ? 'Tablet'
      : /Mobi|iPhone|Android.*Mobile/i.test(ua) ? 'Mobile' : 'Desktop';
    return dt + ' · ' + os + ' · ' + br;
  }
  // Copy-paste prompt for an AI assistant to triage this support ticket.
  function psBuildAiPrompt(t){
    var c = t.context || {};
    var L = [];
    L.push('You are a senior support engineer for Nation Pathways, a multi-tenant housing-management web app for First Nations (a vanilla-JS single-page app served on Cloudflare; a Supabase / PostgREST backend with one isolated database per nation). A user reported the issue below. Work out the single most likely cause and give concrete steps to confirm and fix it.');
    L.push('');
    L.push('## Ticket');
    L.push('- Subject: ' + (t.subject || '(none)'));
    L.push('- Reported by: ' + (t.reporter_name || 'unknown') + (t.reporter_email ? ' <' + t.reporter_email + '>' : '') + (t.reporter_role ? ' — role ' + t.reporter_role : ''));
    L.push('- Nation: ' + (t.nation_name || t.subdomain || 'unknown'));
    L.push('- Source: ' + (PS_SRC[t.source] || t.source || '') + (t.category ? ' · category ' + t.category : ''));
    L.push('- Reported: ' + (t.nation_created_at || t.received_at || ''));
    L.push('');
    L.push('## What the user said');
    L.push((t.body || '(no details provided)').trim());
    var rr = Array.isArray(t.replies) ? t.replies : [];
    if (rr.length){
      L.push('');
      L.push('## Support replies so far');
      rr.forEach(function(r){ L.push('- ' + (r.by || 'support') + ': ' + (r.text || '')); });
    }
    L.push('');
    L.push('## Environment');
    L.push('- Page: ' + (c.page || 'n/a') + (c.url ? ' (' + c.url + ')' : ''));
    L.push('- App version: ' + (c.app_version || 'unknown'));
    L.push('- Device: ' + psDevice(c));
    L.push('- Screen: ' + (c.screen || 'n/a') + ' · viewport ' + (c.viewport || 'n/a') + (c.dpr ? ' @' + c.dpr + 'x' : '') + (c.touch ? ' · touch' : ''));
    if (c.language || c.timezone) L.push('- Locale: ' + [c.language, c.timezone].filter(Boolean).join(' · '));
    if (c.user_agent) L.push('- User agent: ' + c.user_agent);
    if (t.attachment_count) L.push('- Screenshots: ' + t.attachment_count + ' attached (viewable on the nation’s Support page).');
    L.push('');
    L.push('## Answer with');
    L.push('1. The single most likely cause.');
    L.push('2. 3–6 numbered steps to confirm and resolve it.');
    L.push('3. A short, plain-language reply to send the reporter.');
    L.push('4. Anything still needed to be sure.');
    return L.join('\n');
  }
  window.psView = async function(id){
    var t = (_psTickets || []).filter(function(x){ return String(x.id) === String(id); })[0];
    if (!t) return;
    var ctxUrl = (t.context && t.context.url) || '';
    var replies = Array.isArray(t.replies) ? t.replies : [];
    var meta = '<div style="font-size:12px;color:var(--muted);line-height:1.6;margin-bottom:10px;">'
      + '<div><b>' + esc(t.reporter_name || '(unknown)') + '</b>' + (t.reporter_email ? ' &lt;' + esc(t.reporter_email) + '&gt;' : '') + (t.reporter_phone ? ' &middot; ' + esc(t.reporter_phone) : '') + '</div>'
      + '<div>' + esc(t.nation_name || t.subdomain || '') + ' &middot; ' + esc(PS_SRC[t.source] || t.source || '') + (t.reporter_role ? ' (' + esc(t.reporter_role) + ')' : '') + ' &middot; ' + esc(t.category || '') + '</div>'
      + (ctxUrl ? '<div>Page: <a href="' + esc(ctxUrl) + '" target="_blank" rel="noopener">' + esc(ctxUrl) + '</a></div>' : '')
      + (t.attachment_count ? '<div>' + t.attachment_count + ' screenshot(s) &mdash; view on the nation\'s Support page.</div>' : '')
      + '</div>';
    function bubble(mine, who, when, text){
      return '<div style="display:flex;justify-content:' + (mine ? 'flex-end' : 'flex-start') + ';margin:6px 0;">'
        + '<div style="max-width:80%;background:' + (mine ? 'var(--accent-light)' : 'var(--bg)') + ';border:1px solid var(--line);border-radius:12px;padding:8px 11px;">'
        + '<div style="font-size:11px;color:var(--muted);margin-bottom:3px;">' + esc(who) + (when ? ' &middot; ' + esc(when) : '') + '</div>'
        + '<div style="font-size:13px;color:var(--ink);white-space:pre-wrap;word-break:break-word;">' + esc(text) + '</div>'
        + '</div></div>';
    }
    var thread = bubble(false, t.reporter_name || 'Reporter', timeAgo(t.nation_created_at || t.received_at), t.body || '(no details)');
    replies.forEach(function(rp){ thread += bubble(true, rp.by || 'Support', timeAgo(rp.at), rp.text || ''); });
    var threadBox = '<div style="max-height:46vh;overflow-y:auto;border:1px solid var(--line);border-radius:10px;padding:8px 10px;background:var(--surface);">' + thread + '</div>';
    var canReply = !!t.reporter_email;
    var bodyHtml = meta + threadBox
      + (canReply ? '' : '<div style="font-size:12px;color:var(--muted);margin-top:8px;">No email on file for this reporter &mdash; you can\'t reply from here.</div>');
    // AI troubleshooting prompt: a copy-paste block (reporter, device, page,
    // app version + the issue) to drop into any AI assistant for a diagnosis.
    var aiPrompt = psBuildAiPrompt(t);
    bodyHtml += '<details style="margin-top:12px;">'
      + '<summary style="cursor:pointer;font-size:12px;font-weight:700;color:var(--ink);">&#10022; AI troubleshooting prompt</summary>'
      + '<p style="font-size:11px;color:var(--muted);margin:6px 0;">Captures the device, page, app version and issue. Copy it into ChatGPT, Claude or any assistant for a diagnosis and steps.</p>'
      + '<textarea id="ps-ai-prompt" rows="9" style="width:100%;box-sizing:border-box;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11px;line-height:1.55;padding:8px 10px;border:1px solid var(--line);border-radius:8px;resize:vertical;background:var(--surface);color:var(--ink);">' + esc(aiPrompt) + '</textarea>'
      + '<button class="btn sm ghost" type="button" data-act="copy-text" data-copy-el="ps-ai-prompt" data-copy="' + esc(aiPrompt) + '" style="margin-top:6px;">Copy prompt</button>'
      + '</details>';
    // Triage buttons live inside the ticket view now (the row only has Open).
    var st2 = t.platform_status || 'new';
    var triage = [];
    if (st2 === 'new') triage.push({ key: 'start', label: 'Start' });
    if (st2 === 'new' || st2 === 'open') triage.push({ key: 'resolve', label: 'Resolve' });
    if (st2 === 'resolved') triage.push({ key: 'reopen', label: 'Reopen' });
    var res = await dlgForm(t.subject || 'Support request',
      canReply ? [{ key: 'reply', label: 'Reply (emailed to the reporter)', type: 'textarea', rows: 3, placeholder: 'Type a reply... (leave blank to just close)' }] : [],
      { bodyHtml: bodyHtml, okText: canReply ? 'Send reply' : 'Close', cancel: false, extraActions: triage });
    if (!res) return;                         // closed (the top-right x, Escape or backdrop)
    if (res.__action){                        // a triage button (Start/Resolve/Reopen)
      var smap = { start: 'open', resolve: 'resolved', reopen: 'open' };
      await psSetStatus(id, smap[res.__action] || 'open');
      return;                                 // status + list + toast updated; view closed
    }
    var reply = canReply ? ((res.reply || '').trim()) : '';
    if (!reply) return;                       // "Send reply" with an empty box = just close
    // Send reply then STAY closed (the dialog already closed on submit;
    // _psSendReply repaints the inbox). Toast only on the clean path (saved AND
    // emailed) -- the partial/failure paths raise their own dialog.
    var out = await _psSendReply(t, reply);
    if (out && out.saved && out.sent && typeof adminToast === 'function') adminToast('Reply sent.');
  };
  // Append a reply to the ticket's `replies` thread, THEN email the reporter.
  // Order matters: the reply is persisted FIRST so an internal note is never
  // lost just because outbound email isn't set up on the platform project. The
  // email is a separate best-effort step; the two outcomes are reported
  // independently. Needs send-notification deployed to the PLATFORM project with
  // an email provider (EMAIL_PROVIDER + keys) -- see the Support-inbox setup
  // card -- for the email half; the save half only needs support_replies.sql.
  // A 'new' ticket moves to 'in progress' on the first reply. Returns
  // { saved, sent }.
  async function _psSendReply(t, reply){
    // 1) Persist the reply to the thread first.
    var entry = { by: jwtEmail(), at: new Date().toISOString(), text: reply, to: t.reporter_email };
    var replies = (Array.isArray(t.replies) ? t.replies : []).concat([entry]);
    var patch = { replies: replies, updated_at: new Date().toISOString() };
    if ((t.platform_status || 'new') === 'new') patch.platform_status = 'open';
    var saved = false, saveErr = '';
    try {
      var pr = await api('PATCH', '/platform_support_tickets?id=eq.' + encodeURIComponent(t.id), patch, 'return=minimal');
      if (pr && pr.ok){ saved = true; t.replies = replies; if (patch.platform_status) t.platform_status = patch.platform_status; }
      else { saveErr = pr ? ('HTTP ' + pr.status) : 'request failed'; }
    } catch (e){ saveErr = String(e && e.message || e); }

    // 2) Email the reporter (best-effort -- a failure here no longer discards
    // the reply, which is already saved above).
    var replyHtml = '<p>Reply from Nation Pathways support'
      + (t.subject ? ' about your request &ldquo;' + esc(t.subject) + '&rdquo;' : '') + ':</p>'
      + '<p style="white-space:pre-wrap;">' + esc(reply) + '</p>';
    var sent = false, errMsg = '';
    try {
      var r = await afetch(PBASE + '/functions/v1/send-notification', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ to: t.reporter_email, to_name: t.reporter_name || '', subject: 'Re: ' + (t.subject || 'your support request'), html: replyHtml, brand: 'Nation Pathways' })
      });
      if (r.ok){ sent = true; }
      else { var d = await r.json().catch(function(){ return {}; }); errMsg = (d && (d.error || d.message)) || ('HTTP ' + r.status); }
    } catch (e){ errMsg = String(e && e.message || e); }

    try { await audit('platform_support_reply', t.subdomain || t.id, t.reporter_email || ''); } catch (e){}
    psPaint();

    // 3) Report the two outcomes independently so a note is never silently lost.
    if (!saved){
      if (sent){
        dlgAlert('Your reply was emailed to the reporter, but it could not be saved to the ticket thread (' + saveErr + '). Run supabase/platform/support_replies.sql on the platform project so replies persist.', { title: 'Reply emailed' });
      } else {
        dlgAlert('Could not save or email the reply (' + (saveErr || 'save failed') + '). Nothing was sent -- please try again. If it keeps failing, run supabase/platform/support_replies.sql on the platform project and check the Support-inbox email setup.', { title: 'Reply not sent' });
      }
    } else if (!sent){
      dlgAlert('Your reply was saved to the ticket thread, but it was NOT emailed to the reporter (' + errMsg + '). The platform project needs the send-notification function deployed and an email provider configured (EMAIL_PROVIDER + keys) in its Edge Function secrets -- see the "Support inbox setup" card on the Provision tab.', { title: 'Saved, not emailed' });
    }
    return { saved: saved, sent: sent };
  }
  // Small transient toast (the admin panel had only blocking dialogs). Used so a
  // triage status change gives visible feedback instead of the row silently
  // dropping out of a filtered view.
  function adminToast(msg){
    try {
      if (!document.getElementById('admin-toast-style')){
        var sEl = document.createElement('style'); sEl.id = 'admin-toast-style';
        sEl.textContent = '.admin-toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%) translateY(10px);background:var(--dark);color:#fff;padding:10px 16px;border-radius:10px;font-size:13px;font-weight:600;font-family:var(--sans);box-shadow:0 6px 24px rgba(0,0,0,.25);z-index:9999;opacity:0;transition:opacity .18s,transform .18s;pointer-events:none;max-width:88vw;}.admin-toast.show{opacity:1;transform:translateX(-50%) translateY(0);}';
        document.head.appendChild(sEl);
      }
      var el = document.createElement('div'); el.className = 'admin-toast'; el.textContent = String(msg || '');
      document.body.appendChild(el);
      requestAnimationFrame(function(){ el.classList.add('show'); });
      setTimeout(function(){ el.classList.remove('show'); setTimeout(function(){ if (el.parentNode) el.parentNode.removeChild(el); }, 220); }, 2400);
    } catch (e){}
  }
  window.psSetStatus = async function(id, status){
    var prevT = (_psTickets || []).filter(function(x){ return String(x.id) === String(id); })[0];
    var prev = prevT ? (prevT.platform_status || 'new') : 'new';
    var patch = { platform_status: status, updated_at: new Date().toISOString() };
    if (status === 'resolved'){ patch.resolved_by = jwtEmail(); patch.resolved_at = new Date().toISOString(); }
    else { patch.resolved_by = null; patch.resolved_at = null; }
    var r = await api('PATCH', '/platform_support_tickets?id=eq.' + encodeURIComponent(id), patch, 'return=minimal');
    if (!r.ok){ dlgAlert('Could not update the ticket (HTTP ' + r.status + ').', { title: 'Support' }); return; }
    var t = (_psTickets || []).filter(function(x){ return String(x.id) === String(id); })[0];
    if (t){ t.platform_status = status; t.resolved_by = patch.resolved_by; t.resolved_at = patch.resolved_at; }
    psPaint();
    adminToast(status === 'resolved' ? 'Resolved' : (prev === 'resolved' ? 'Reopened' : 'Marked in progress'));
  };

  function renderProvisionResults(d){
    var steps = (d && d.steps) || [];
    var rows = steps.map(function(s){
      return '<tr><td>' + (s.ok ? '✅' : '⚠️') + '</td><td><b>' + esc(s.name) + '</b></td>'
        + '<td style="font-size:12px;color:var(--muted);">' + esc(s.detail) + '</td></tr>';
    }).join('');
    var head = d.ok
      ? '<div class="msg ok" style="display:block;">Provisioned <b>' + esc(d.subdomain) + '</b>. Registry updated.</div>'
      : '<div class="msg err" style="display:block;">Finished with issues - review the steps below.</div>';
    // Show the generated ED password once, prominently.
    var pwBox = (d && d.ed_password)
      ? '<div class="msg ok" style="display:block;">Sign-in created for <b>' + esc(d.ed_email || '') + '</b>. Temporary password (shown once): <code style="font-size:14px;">' + esc(d.ed_password) + '</code><br><span style="font-size:12px;">Give this to the ED and have them change it on first login. Save it in your password manager now.</span></div>'
      : '';
    var mel = document.getElementById('pv-msg'); if (mel){ mel.className = 'msg'; mel.textContent = ''; }
    document.getElementById('pv-results').innerHTML = head + pwBox
      + '<div class="card"><h3>Result</h3><table><tbody>' + rows + '</tbody></table>'
      + '<button class="btn sm" type="button" data-act="home" style="margin-top:10px;">Back to nations</button></div>';
  }

  // ==========================================================================
  // Subscription agreement PDF + per-nation document library
  // ==========================================================================
  var STORE = PBASE + '/storage/v1';
  var DOC_BUCKET = 'nation-docs';

  // Lazy-load jsPDF (same build the nation app uses). CSP allows cdnjs here.
  var _jspdfLoading = null;
  function ensureJsPdf(cb, onerr){
    if (window.jspdf && window.jspdf.jsPDF) { cb(); return; }
    if (_jspdfLoading) { _jspdfLoading.then(cb, onerr); return; }
    _jspdfLoading = new Promise(function(resolve, reject){
      var s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
      s.onload = resolve; s.onerror = function(){ reject(new Error('jspdf load failed')); };
      document.head.appendChild(s);
    });
    _jspdfLoading.then(cb, onerr);
  }

  // The agreement, marker-formatted. Placeholders: {{NATION}} {{ADDRESS}} {{DATE}}.
  // Markers:  >disclaimer  #title  %subtitle  ##section  ###clause  -bullet  (blank)=gap
  var AGREEMENT_TPL = [
    '#SOFTWARE SUBSCRIPTION AGREEMENT',
    '%Nation Pathways - Housing Management Platform',
    'This Software Subscription Agreement (the "Agreement") is made as of the date of last signature below (the "Effective Date") between:',
    '{{PROVIDER_PARTY}} (the "Provider"), and',
    '{{NATION}}, a First Nation with administrative offices at {{ADDRESS}} (the "Nation").',
    '##Background',
    '-The Nation operates a housing department that manages homes, applications, tenancies, maintenance, capital projects and related finances for its members.',
    '-The Provider makes available a housing-management software platform designed for First Nations housing departments.',
    "-Both parties intend that the Nation's data remain under the Nation's ownership and control at all times, consistent with the principles of OCAP(R) (Ownership, Control, Access and Possession).",
    "-The parties acknowledge the United Nations Declaration on the Rights of Indigenous Peoples (UNDRIP), including Article 23 (the right of Indigenous peoples to be actively involved in developing and administering housing programmes through their own institutions) and Article 31 (the right of Indigenous peoples to maintain, control, protect and develop their data and cultural heritage), and the United Nations Declaration on the Rights of Indigenous Peoples Act, S.C. 2021, c. 14. This Agreement is intended to support the Nation's administration of its own housing programme through its own institutions.",
    '-The parties therefore agree as follows.',
    '##1. Definitions',
    '"Customer Data" means all data, records, documents, images and other content submitted to or generated within the Platform by or for the Nation, including personal information of the Nation\'s members, applicants, tenants, staff and contractors.',
    '"Platform" means the Provider\'s hosted housing-management software, including its staff application, tenant/applicant portal, and all modules listed in Schedule A, together with associated documentation.',
    '"Order Form" means Schedule A to this Agreement, which records the subscription tier, fees, term and options selected by the Nation.',
    '"Users" means individuals authorized by the Nation to access the Platform, including staff, leadership, consultants (subject to Section 2.4), and members using the tenant/applicant portal.',
    '"Setup Services" means the one-time onboarding services described in Schedule B.',
    '"Subscription Term" means the Initial Term and each Renewal Term described in Section 8.',
    '##2. Subscription and Access',
    '###2.1 Grant',
    'Subject to this Agreement and payment of the Fees, the Provider grants the Nation a non-exclusive, non-transferable right during the Subscription Term for its Users to access and use the Platform for the Nation\'s internal housing-administration purposes.',
    "###2.2 The Nation's workspace",
    "The Provider will provision a dedicated workspace for the Nation, including a database used solely for the Nation's Customer Data (no other customer's data is stored in the Nation's database), the Nation's own subdomain, and the Nation's branding as supplied by the Nation.",
    '###2.3 Users',
    'The Nation may authorize an unlimited number of Users. The Nation is responsible for its Users\' compliance with this Agreement, for maintaining the accuracy of role assignments, and for promptly deactivating Users who should no longer have access. Login credentials are personal and must not be shared.',
    '###2.4 Consultants and outside contractors',
    "The Nation may grant restricted access to external consultants using the Platform's per-user feature-access controls. Such access is at the Nation's direction and risk, and consultants are Users for the purposes of this Agreement.",
    '###2.5 Restrictions',
    "The Nation will not (and will not permit anyone to): resell or provide the Platform to any third party other than Users; copy, modify or create derivative works of the Platform; reverse engineer the Platform except to the extent permitted by law; use the Platform to violate applicable law; or attempt to access another customer's data.",
    '##3. Provider Obligations',
    '###3.1 Hosting and data location',
    "The Provider will host the Platform and store Customer Data (including backups) on infrastructure located in Canada, and will not transfer Customer Data outside Canada without the Nation's prior written consent, except as strictly required to deliver a feature the Nation has enabled (in which case the Provider will identify the subprocessor and location in advance).",
    '###3.2 Availability and support',
    'The Provider will provide the Platform and support in accordance with Schedule C (Support and Service Levels).',
    '###3.3 Backups',
    "The Provider will maintain automated daily backups of the Nation's database, retained for at least seven (7) days, and will restore from backup without additional charge where data loss results from a Platform failure.",
    '###3.4 Security',
    'The Provider will maintain administrative, technical and organizational safeguards appropriate to the sensitivity of Customer Data, including encryption of data in transit, role-based access control, per-action approval authorities, and tamper-resistant (append-only) audit logging of material actions within the Platform.',
    '###3.5 Updates',
    'The Provider will maintain and update the Platform at no additional charge. Updates will not materially reduce the functionality the Nation has subscribed to during a Subscription Term.',
    '###3.6 Transparency reporting',
    'At least once per contract year, and additionally on the Nation\'s reasonable request, the Provider will give the Nation a written transparency summary covering: availability performance against Schedule C; any security incidents affecting the Nation and their resolution; written confirmation that Customer Data (including backups) remained on infrastructure in Canada in accordance with Section 3.1; any subprocessor additions or changes (Schedule D); and material changes to the Platform. The Provider does not place advertising trackers or third-party analytics in the Platform; operational logs are used only to operate, support and secure the service.',
    '##4. Customer Data - Ownership and Sovereignty',
    '###4.1 Ownership',
    'As between the parties, the Nation owns all right, title and interest in and to Customer Data. The Provider acquires no rights in Customer Data other than the limited license in Section 4.2.',
    '###4.2 Limited license',
    'The Nation grants the Provider a limited, non-exclusive license to host, process, transmit, display and back up Customer Data solely as necessary to provide and support the Platform, and for no other purpose.',
    '###4.3 Prohibited uses',
    'The Provider will not sell Customer Data; will not share Customer Data with any third party except subprocessors necessary to deliver the service; will not use Customer Data for advertising or profiling; and will not use Customer Data to train any artificial-intelligence model. The optional AI Assistant operates only if the Nation selects and initials that add-on in Schedule A; that selection constitutes the Nation\'s prior written approval under Section 3.1 for the limited out-of-Canada processing described in Schedule D. AI queries are processed by the Provider\'s AI subprocessor under agreements that prohibit the use of the Nation\'s data for model training; the AI Assistant has read-only access governed by the requesting User\'s permissions, and the Nation may disable it at any time in Platform settings.',
    '###4.4 Access and control',
    "The Nation controls which Users may access which functions and records through the Platform's role, approval-authority and feature-access settings. The Provider will access the Nation's workspace only for support, maintenance, or as directed by the Nation, and such access is logged.",
    '###4.5 Export',
    'The Nation may request, and the Provider will deliver within fifteen (15) business days, a complete export of Customer Data in machine-readable formats (such as CSV/JSON, plus stored files in their native formats) at no charge no more than twice per year, and at a reasonable fee thereafter.',
    '###4.6 Return and deletion on termination',
    "For sixty (60) days following expiry or termination of this Agreement, the Provider will make a complete export of Customer Data available to the Nation as described in Section 4.5 at no charge. Following that period (or earlier at the Nation's written direction), the Provider will permanently delete Customer Data from production systems, with deletion from rolling backups occurring in the ordinary course within seven (7) days thereafter, and will certify deletion on request.",
    '###4.7 Privacy compliance and breach notice',
    'Each party will comply with privacy laws applicable to it in respect of personal information contained in Customer Data, including the Personal Information Protection and Electronic Documents Act (Canada) to the extent applicable. The Provider will notify the Nation without undue delay, and in any event within seventy-two (72) hours, after becoming aware of any breach of security leading to unauthorized access to or disclosure of Customer Data, and will cooperate with the Nation\'s reasonable investigation and notification obligations.',
    '###4.8 OCAP(R) alignment',
    'The parties record how this Agreement gives effect to the principles of OCAP(R): Ownership - the Nation owns all Customer Data (Section 4.1); Control - the Nation controls access, roles and approvals within the Platform, and the Provider may use Customer Data only as the Nation permits (Sections 4.2-4.4); Access - the Nation may access and export its complete data at any time (Section 4.5); Possession - on exit, the Nation takes possession of its complete records and the Provider deletes its copies (Section 4.6). OCAP(R) is a registered trademark of the First Nations Information Governance Centre (FNIGC); the Provider is not affiliated with, endorsed by, or certified by FNIGC, and this Section describes contractual commitments, not a certification.',
    '###4.9 UNDRIP and interpretation',
    'This Agreement shall be interpreted in a manner consistent with the United Nations Declaration on the Rights of Indigenous Peoples, including the Nation\'s right of self-determination, its right to administer its housing programmes through its own institutions (Article 23), and its rights in respect of its data and information (Article 31 and the principles of Indigenous data sovereignty). Nothing in this Agreement abrogates or derogates from the Nation\'s inherent, Aboriginal or treaty rights, or from the Nation\'s own laws, customs and governance processes. If any provision of this Agreement is ambiguous, the interpretation that best upholds the Nation\'s ownership and control of Customer Data prevails.',
    '###4.10 Government and third-party demands',
    'If the Provider receives a court order, subpoena, or other governmental or third-party demand for Customer Data, the Provider will (unless legally prohibited from doing so): promptly notify the Nation before any disclosure; disclose only the minimum Customer Data it is legally compelled to disclose; and reasonably cooperate, at the Nation\'s request and expense, with the Nation\'s efforts to contest, limit or seek protective treatment of the demand. The Provider will not voluntarily disclose Customer Data to any government or third party.',
    '##5. Setup Services and Data Migration',
    'The Provider will perform the Setup Services described in Schedule B for the one-time fee in Schedule A. Before signature, the Provider will confirm the setup scope in writing following a scoping call, including any additional flat-fee line items for unusually large or complex historical data. The setup fee and any such line items stated in Schedule A are fixed: the Provider will not invoice the Nation for setup amounts beyond those stated in Schedule A.',
    '##6. Nation Obligations',
    "The Nation will: designate a primary administrative contact; provide source records reasonably required for migration in the condition described in Schedule B; ensure information it submits is, to its knowledge, accurate; use the Platform in compliance with applicable law, including privacy law applicable to the Nation's handling of member and tenant information; and pay Fees when due.",
    '##7. Fees and Payment',
    '###7.1 Fees',
    'The Nation will pay the subscription fees, one-time setup fee, and any selected add-on fees stated in Schedule A (the "Fees"). All amounts are in Canadian dollars and exclusive of applicable taxes, if any.',
    '###7.2 Billing',
    'Unless Schedule A states otherwise, subscription Fees are invoiced annually in advance, with billing aligned to the April-March fiscal year where the Nation requests it. Monthly billing, where selected, is charged at the monthly rate stated in Schedule A. Invoices are payable within thirty (30) days.',
    '###7.3 Fee changes',
    'Fees are fixed for the Initial Term. The Provider may adjust Fees effective at a Renewal Term by giving at least sixty (60) days\' written notice before renewal; the Nation may decline renewal in accordance with Section 8.',
    '###7.4 Late amounts',
    'Amounts more than thirty (30) days overdue may bear interest at 1% per month (12.68% annually). The Provider will not suspend the Nation\'s access for non-payment without first giving at least thirty (30) days\' written notice specifically referencing suspension, and will not delete Customer Data as a consequence of non-payment except in accordance with Section 4.6 following termination.',
    '##8. Term and Termination',
    '###8.1 Term',
    'This Agreement begins on the Effective Date and continues for the initial term stated in Schedule A (the "Initial Term"). It renews automatically for successive one-year terms (each a "Renewal Term") unless either party gives written notice of non-renewal at least sixty (60) days before the end of the then-current term.',
    '###8.2 Termination for cause',
    'Either party may terminate this Agreement if the other party materially breaches it and fails to cure the breach within thirty (30) days of written notice describing the breach.',
    '###8.3 Termination by the Nation for data-commitment breach',
    'Without limiting Section 8.2, a breach by the Provider of Section 3.1 (data location) or Section 4.3 (prohibited uses) is deemed material and, if not cured (where curable) within ten (10) days of notice, entitles the Nation to terminate immediately and receive a pro-rata refund of prepaid subscription Fees for the unused portion of the term.',
    '###8.4 Effect of termination',
    'Upon expiry or termination: the Nation\'s access ends (subject to the export period in Section 4.6); Fees accrued to the termination date remain payable; and Sections 4.5-4.10, 9, 11, 12, 13, 14 and 16 survive.',
    '###8.5 Business continuity',
    "If the Provider decides to permanently discontinue the Platform, the Provider will give the Nation at least ninety (90) days' written notice, will extend the export period in Section 4.6 to cover that notice period, and will provide reasonable transition assistance (data export, format documentation, and orderly handover) at the hourly rate in Schedule B. The Provider will maintain current documentation of the Platform's data formats sufficient for the Nation, or a successor provider acting for it, to make full use of exported Customer Data.",
    '##9. Confidentiality',
    "Each party will protect the other party's non-public information received under this Agreement with at least the care it uses for its own confidential information (and no less than reasonable care), will use it only to perform this Agreement, and will not disclose it except to personnel and advisors bound by confidentiality obligations, or as required by law with prompt notice to the other party where permitted. Customer Data is the Nation's confidential information. Pricing granted to the Nation under Schedule A is confidential to both parties; this Section does not restrict the Nation's internal governance processes (including Chief and Council review) or any disclosure required by the Nation's accountability obligations to its members or funders.",
    '##10. Intellectual Property',
    'The Provider owns the Platform and all related intellectual property, including improvements. No rights are granted to the Nation other than the subscription rights in Section 2. The Nation owns its Customer Data (Section 4.1) and its own names, marks and branding; the Nation grants the Provider a limited license to display them within the Nation\'s own workspace solely to provide the service. If the Nation provides suggestions or feedback, the Provider may use it to improve the Platform without obligation, provided doing so never incorporates Customer Data.',
    '##11. Warranties and Disclaimers',
    'The Provider warrants that: (a) it will provide the Platform with reasonable skill and care; (b) the Platform will materially conform to its documentation; and (c) it will not knowingly introduce malicious code. Except as stated in this Agreement, the Platform is provided "as is" and the Provider disclaims all other warranties, express or implied, including merchantability, fitness for a particular purpose and non-infringement, and does not warrant that the Platform will be uninterrupted or error-free. The Platform supports, but does not replace, the Nation\'s own decision-making; housing decisions (including allocations, approvals and financial decisions) remain the Nation\'s.',
    '##12. Indemnities',
    "The Provider will defend and indemnify the Nation against third-party claims alleging that the Platform, as provided by the Provider and used as permitted, infringes Canadian intellectual-property rights, and will pay resulting damages finally awarded or agreed in settlement. If such a claim arises, the Provider may procure the right to continue, modify the Platform to be non-infringing, or terminate the affected subscription with a pro-rata refund. The Nation will defend and indemnify the Provider against third-party claims arising from Customer Data content the Nation submits or the Nation's use of the Platform in violation of law, except to the extent caused by the Provider's breach of this Agreement.",
    '##13. Limitation of Liability',
    "Except for (i) a party's indemnity obligations under Section 12, (ii) the Provider's breach of Section 4.3 (prohibited uses of Customer Data), or (iii) either party's gross negligence or wilful misconduct: neither party is liable for indirect, incidental, special or consequential damages, or loss of profits or revenue; and each party's total aggregate liability under this Agreement is limited to the Fees paid or payable by the Nation in the twelve (12) months preceding the event giving rise to the claim. For breaches described in clause (ii), the Provider's aggregate liability cap is instead two (2) times such Fees.",
    '##14. Publicity',
    "Neither party will publicly name the other, or use the other's name, logo or marks in marketing, case studies, references or announcements, without the other party's prior written consent. For the Nation, such consent may only be given in accordance with the Nation's own governance processes.",
    '##15. Dispute Resolution and Governing Law',
    'The parties will first attempt in good faith to resolve any dispute through discussion between designated representatives for at least thirty (30) days. Failing resolution, the parties will attempt mediation with a mutually agreed mediator before commencing proceedings, except where urgent injunctive relief is required. This Agreement is governed by the laws of the Province of Ontario and the federal laws of Canada applicable in it, without prejudice to the Nation\'s inherent and treaty rights, which are not affected by this Agreement. The parties attorn to the non-exclusive jurisdiction of the courts of Ontario. [Note to counsel: jurisdiction, venue and any dispute-resolution preferences of the Nation - including arbitration or the Nation\'s own processes - should be settled per negotiation.]',
    '##16. General',
    '-Entire agreement. This Agreement (including its Schedules) is the entire agreement between the parties regarding its subject matter and supersedes prior discussions.',
    '-Amendment. Amendments must be in writing and signed by both parties.',
    '-Assignment. Neither party may assign this Agreement without the other\'s written consent, except the Provider may assign it to a corporation it forms to carry on the Nation Pathways business, or in connection with a merger or sale of that business, with written notice to the Nation; the Nation may terminate within sixty (60) days of such notice if the assignee is unacceptable to it, acting reasonably, with a pro-rata refund of prepaid Fees.',
    '-Resellers and referral partners. The Provider may market the Platform through independent resellers or referral partners. Any such reseller is not a party to this Agreement, has no authority to bind the Provider, set or change prices, grant discounts or make commitments or warranties on its behalf, and has no access to Customer Data. The Nation contracts only with the Provider, and only this Agreement (and written amendments signed by the Provider) governs the Nation\'s subscription.',
    '-Subcontracting. The Provider may use the subprocessors and third-party systems listed in Schedule D to deliver the Platform and remains responsible for them. The Provider will give the Nation at least thirty (30) days\' written notice before adding or replacing a subprocessor that will process Customer Data; if the Nation reasonably objects on data-protection grounds and no resolution is found, the Nation may terminate the affected feature or this Agreement with a pro-rata refund of prepaid Fees.',
    '-Force majeure. Neither party is liable for delay or failure caused by events beyond its reasonable control, provided it uses reasonable efforts to mitigate.',
    '-Notices. Notices must be in writing and delivered to the contacts listed in Schedule A (email is sufficient, with confirmation of receipt for termination or breach notices).',
    '-Severability; waiver. Invalid provisions are severed without affecting the remainder; a waiver applies only to the instance given in writing.',
    '-Counterparts. This Agreement may be signed in counterparts, including electronically.',
    '##17. Execution',
    'IN WITNESS WHEREOF, the parties have executed this Agreement by their duly authorized representatives as of the Effective Date. Each signatory confirms that they are authorized to bind the party for which they sign. Where the Nation\'s governance processes require it, the Nation\'s signature may be supported by a Band Council Resolution referenced below.',
    '@SIG|nation',
    '@SIG|provider',
    '##Schedule A - Order Form',
    'Fill in the Nation\'s current home count and select one billing option. Prices are in Canadian dollars and match the Provider\'s published schedule as of the Effective Date. Prices are locked for the signed term; there are no discounts.',
    '###Subscription (flat per-home plan)',
    '{{FEE_BANDS}}',
    '-Tribal Council / special deployments may be individually quoted in place of the above.',
    '###Billing and options',
    'Billing option selected: [ ] Annual (invoiced annually in advance)     [ ] Monthly (billed monthly; annual/12 + 10% as shown above)',
    'Setup (one-time): {{FEE_SETUP}}. Setup may be paid up front or spread across the first year\'s invoices at no extra cost.',
    'Optional add-on: [ ] AI Staff Assistant - {{FEE_AI}}/month (the same flat fee for every plan size; includes up to 3,000,000 AI tokens per month, with no separate AI-vendor bill to the Nation; beyond the included allotment the assistant pauses for the month unless the Nation requests a higher limit, in which case additional usage is billed at {{FEE_AI_OVER}} per additional 1,000,000 tokens). Acknowledgement and approval: by selecting this add-on, the Nation acknowledges and approves that each AI query (the staff question and the minimum related housing records needed to answer it) is processed in the United States by the Provider\'s AI subprocessor (Anthropic) as described in Schedule D; that this data is read-only for the query, is not retained for model training, and that the feature may be disabled by the Nation at any time in Platform settings. This selection is the Nation\'s written approval under Section 3.1. Initials: ____________',
    'Optional add-on: [ ] Text-message notifications - {{FEE_SMS}}/month including 500 text messages, then $0.05 per additional text. Contractor portal sign-in codes are sent free of charge and are not counted toward the 500.',
    'Email delivery method (Schedule D): [ ] Nation\'s own Microsoft 365 tenant (requires the Nation\'s Microsoft administrator to grant application consent during setup)     [ ] Provider-managed transactional email service (Resend or SendGrid - United States; see Schedule D)',
    'Additional setup line items from scoping call (if any; flat fees - Section 5): ______________________________',
    '###Term and contacts',
    'Initial Term: [ ] One (1) year from the Effective Date     [ ] Other: ______________',
    'Included modules: applications & waitlist, unit inventory, tenants, matching, maintenance & work orders, renovations & RFQ tendering, contractor registry, unit mapping & photos, inspections, capital projects, finance, email intake (forward-to-file), the Chief & Council leadership dashboard, in-app help & support, the tenant/applicant portal, and the contractor portal.',
    'Nation\'s primary contact for notices: name ____________________ email ____________________',
    'Provider contact for notices: {{PROVIDER_NOTICE}}',
    '##Schedule B - Setup Services (Scope)',
    '###Included in the setup fee',
    '-Provisioning of the Nation\'s dedicated workspace, database, subdomain and branding.',
    '-Configuration of roles, approval authorities and module settings with the Nation\'s administrator.',
    '-Email notification setup using the delivery method selected in Schedule A. Where the Nation\'s own Microsoft 365 tenant is selected, the Nation is responsible for having its Microsoft administrator grant the required application consent; if that consent is not obtained within thirty (30) days of the Effective Date, the parties will proceed with the transactional email service option (Schedule D) so go-live is not delayed.',
    '-Migration of the Nation\'s current unit, tenant and application/waitlist records from up to three (3) source files or systems supplied in reasonably usable condition (spreadsheets, exports, or organized paper records).',
    '-Migration method: where AI tools assist with data mapping, they are used on column structure and synthetic sample data only (Section 4.3); the Nation\'s actual records are transformed and loaded by the Provider directly onto the Nation\'s infrastructure in Canada and are never submitted to AI systems.',
    '-Live remote training: two (2) sessions (Small tier), four (4) sessions (Mid-size tier), or six (6) sessions (Large tier), each up to 90 minutes, recorded for the Nation\'s reuse.',
    '-Go-live support for sixty (60) days following the training period.',
    '###Not included (quoted as flat line items in Schedule A before signature, if requested)',
    '-Entry or cleanup of extensive historical/archival records beyond current state.',
    '-Migration from more than three source systems, or data requiring substantial cleanup or deduplication.',
    '-On-site (in-community) training and related travel.',
    'The Provider will not invoice setup amounts beyond those stated in Schedule A (Section 5). If source data turns out to be materially worse than represented, the parties will discuss scope in good faith, but any additional fee requires the Nation\'s written agreement.',
    '###Additional services and travel (hourly)',
    '-Work outside the included scope that the Nation requests in writing - for example extended data cleanup or entry of historical records, additional training sessions, custom reports, or consulting - is billed at {{FEE_HOURLY}} per hour, in ten (10) minute increments. The Provider will give a written estimate before starting, and will not exceed the estimate without the Nation\'s written approval.',
    '-Where the Nation requests on-site work, travel expenses (transportation, accommodation, meals and incidentals) are billed at the rates in the National Joint Council (NJC) Travel Directive in effect at the time of travel, at cost, with no markup.',
    '-Time spent in travel is billed at fifty percent (50%) of the hourly rate ({{FEE_TRAVEL_HR}} per hour), to a maximum of eight (8) hours of travel time per travel day.',
    '##Schedule C - Support and Service Levels',
    '###Support',
    '-Email support at hello@nationpathways.com, business hours 9:00-17:00 Eastern, Monday to Friday excluding statutory holidays.',
    '-Response service level: every support request receives a response within twenty-four (24) business hours of receipt (business hours as defined above; hours resume the next business day). Critical issues (Platform unavailable or data at risk) are prioritized ahead of all other requests.',
    '###Availability',
    '-Target availability of 99.5% per calendar month, excluding scheduled maintenance (announced at least 24 hours in advance and scheduled outside business hours where practicable) and force majeure.',
    '-If availability falls below target in two consecutive months, the Nation may request a service credit of 5% of that month\'s subscription fee per full percentage point below target, up to 25% of the monthly fee, as its exclusive remedy for availability shortfalls.',
    '###Data protection operations',
    '-Automated daily database backups retained for at least seven (7) days (Section 3.3).',
    '-Offline-capable field workflows: work entered on degraded connections is queued on-device and synchronized when connectivity returns.',
    '-Append-only audit logging of material actions, available to the Nation\'s authorized administrators within the Platform.',
    '##Schedule D - Third-Party Systems and Subprocessors',
    'The Provider uses the following third-party systems to deliver the Platform. Systems marked "core" are required for the service; systems marked "optional" process Customer Data only if the Nation enables the corresponding feature.',
    '###Supabase (core)',
    'Role: Database, authentication, file storage, serverless functions. Customer Data processed: all Customer Data in the Nation\'s dedicated database and storage. Data location: Canada (Canadian region project).',
    '###Cloudflare (core)',
    'Role: Web delivery, DNS, network security for the application. Customer Data processed: data in transit only; no persistent storage of Customer Data. Data location: global edge network (transit); no storage.',
    '###Email delivery (core) - one of the following, as recorded in Schedule A',
    'Role: outbound email notifications (e.g., application confirmations, work orders, tenant copies). Customer Data processed: names, email addresses, notification content and any attached documents (e.g., PDF copies) of outbound messages. Data location: (a) Nation\'s own Microsoft 365 tenant (Graph): per the Nation\'s Microsoft tenant region. (b) Transactional email service (Resend or SendGrid): United States (message content in transit and delivery logs).',
    '###Anthropic (optional - AI Assistant add-on)',
    'Role: processes staff questions for the AI Assistant. Customer Data processed: the staff question and the minimum related housing records needed to answer it; read-only; not used for model training. Data location: United States.',
    '###OpenStreetMap (core - mapping features)',
    'Role: map display for unit locations. Customer Data processed: unit coordinates only (no names or personal information). Data location: global (OpenStreetMap Foundation infrastructure).',
    '###SMS provider (optional - text-message notifications and phone / text sign-in) - Twilio or Telnyx',
    'Role: sends text-message (SMS) notifications and one-time sign-in / two-factor codes. Customer Data processed: recipient mobile numbers and the message content sent (e.g., a work-order, portal-invite or submission notice carrying a property address and a secure link, or a one-time verification code); not used for any other purpose. Applies only where the Nation enables the text-message add-on, or where a staff member or contractor uses phone / text sign-in or text-based two-factor authentication. Data location: United States (message content in transit and delivery logs).',
    'Email delivery depends on the Nation\'s setup, and the method used is recorded in Schedule A. Where the Nation operates Microsoft 365 and its Microsoft administrator grants the required application consent, notifications are sent from the Nation\'s own mailbox and message content remains within the Nation\'s Microsoft environment (option (a)). Where that is not available - including where the Provider is not granted administrator access to configure the Nation\'s Microsoft tenant - the Provider uses a transactional email service (option (b)), in which case message content transits, and delivery logs are held on, infrastructure located in the United States. In all cases, email by its nature leaves the Platform to reach recipients\' own mail systems. The parties may switch between email delivery options after the Effective Date by written agreement (email sufficient), and this Schedule is deemed updated accordingly.',
    'For clarity: the AI Assistant is a paid optional add-on that operates only where the Nation has selected and initialled it in Schedule A, which constitutes the Nation\'s acknowledgement and approval of the processing described above (Sections 3.1 and 4.3). Query data is processed outside Canada only for the duration of each query, is not retained for training, and the feature can be disabled by the Nation at any time in Platform settings, at which point no Customer Data flows to that subprocessor. Apart from outbound email delivered under option (b) above, text messages sent through the text-message add-on or phone / text sign-in, and the optional AI Assistant, no listed system stores Customer Data outside Canada. The Provider will keep this Schedule current under the subcontracting terms in Section 16.'
  ].join('\n');

  // Consulting Services Agreement -- governs hourly / fixed-price professional
  // services (the Time & activities billing: consulting, economic development,
  // grant work, project management, data work, training, custom reports). Rates
  // come from the same fee schedule as the invoice builder (feePrice tokens), so
  // the contract rate always matches what gets billed. {{SERVICES}} is generated
  // from SVC_TREE so the service list can't drift from the time-log categories.
  var CONSULTING_SLA_TPL = [
    '#CONSULTING SERVICES AGREEMENT',
    '%Professional and Advisory Services',
    'This Consulting Services Agreement (the "Agreement") is made as of the date of last signature below (the "Effective Date") between:',
    '{{PROVIDER_PARTY}} (the "Consultant"), and',
    '{{NATION}}, a First Nation with administrative offices at {{ADDRESS}} (the "Nation").',
    '##Background',
    '-The Nation from time to time requires professional and advisory services - for example consulting, economic development, grant and funding support, project management, data work, training and custom reporting.',
    '-The Consultant provides those services and the parties wish to record the terms, rates and service levels that apply.',
    '-Both parties intend that the Nation\'s data and records remain under the Nation\'s ownership and control at all times, consistent with the principles of OCAP(R) (Ownership, Control, Access and Possession).',
    '-The parties therefore agree as follows.',
    '##1. Definitions',
    '"Services" means the professional and advisory services the Consultant provides to the Nation under this Agreement, as described in Schedule A and in each Work Request.',
    '"Work Request" means a written request from the Nation (email is sufficient) describing a specific task or engagement, which the Consultant confirms in writing with an estimate before starting.',
    '"Deliverables" means the reports, documents, plans, applications and other work product the Consultant prepares for the Nation under a Work Request.',
    '"Fees" means the amounts payable for the Services at the rates in Schedule A.',
    '"Nation Data" means all data, records, documents and information the Nation provides to, or the Consultant generates for, the Nation under this Agreement.',
    '##2. Services',
    '-2.1 Scope. The Consultant will provide the Services described in Schedule A, as requested by the Nation through Work Requests. No work is chargeable unless the Nation has requested it in writing and the Consultant has confirmed it with a written estimate.',
    '-2.2 Standard of care. The Consultant will perform the Services with the reasonable skill, care and diligence expected of a qualified professional, in accordance with applicable law.',
    '-2.3 The Nation\'s direction. The Services support, but do not replace, the Nation\'s own decision-making. Decisions, approvals and the use of any Deliverable remain the Nation\'s.',
    '-2.4 Independent contractor. The Consultant is an independent contractor, not an employee, partner or agent of the Nation, and is responsible for its own taxes, insurance and tools.',
    '##3. Service levels',
    '-3.1 Requesting work. The Nation requests Services by a Work Request to the contact in Schedule A. The Consultant will acknowledge a Work Request within two (2) business days.',
    '-3.2 Estimates and authorization. Before starting chargeable work, the Consultant will give the Nation a written estimate of hours or a fixed price, and will not exceed an approved estimate without the Nation\'s written approval.',
    '-3.3 Scheduling. The parties will agree target dates for each engagement in the Work Request. The Consultant will tell the Nation promptly if a target date is at risk.',
    '-3.4 Progress. For an engagement longer than one month, the Consultant will give the Nation a brief written progress update at least monthly.',
    '##4. Fees, travel and invoicing',
    '-4.1 Rates. Services are billed at the rates in Schedule A. Hourly work is billed in ten (10) minute increments.',
    '-4.2 Travel. Where the Nation requests on-site or travel work, travel time is billed at the Schedule A travel rate (to a maximum of eight (8) hours of travel time per travel day), and travel expenses (transportation, accommodation, meals and incidentals) are billed at the rates in the National Joint Council (NJC) Travel Directive in effect at the time of travel, at cost, with no markup.',
    '-4.3 Fixed price. Where a Work Request is quoted as a fixed price, that price applies in place of hourly rates for the described scope; a change to scope is handled as a new estimate.',
    '-4.4 Invoicing. The Consultant invoices monthly in arrears for work performed, itemized by Work Request. Invoices are payable within thirty (30) days.',
    '-4.5 Late amounts. Amounts more than thirty (30) days overdue may bear interest at 1% per month (12.68% annually).',
    '-4.6 Taxes. Fees are exclusive of applicable taxes, which are added where they apply.',
    '##5. Nation Data, confidentiality and OCAP(R)',
    '-5.1 Ownership. The Nation owns all Nation Data and, once paid for, all Deliverables. The Consultant acquires no rights in Nation Data beyond using it to perform the Services.',
    '-5.2 Confidentiality. Each party will protect the other\'s non-public information with at least reasonable care, use it only to perform this Agreement, and not disclose it except to personnel and advisors bound by confidentiality, or as required by law with prompt notice to the other party where permitted.',
    '-5.3 OCAP(R). The Consultant will handle Nation Data consistently with the Nation\'s ownership, control, access and possession of its own information. On the Nation\'s request, or on expiry of this Agreement, the Consultant will return or securely delete the Nation Data in its possession, keeping only what law requires. OCAP(R) is a registered trademark of the First Nations Information Governance Centre (FNIGC); the Consultant is not affiliated with, endorsed by, or certified by FNIGC, and this Section describes contractual commitments, not a certification.',
    '-5.4 Privacy. Each party will comply with privacy laws applicable to it in respect of personal information handled under this Agreement.',
    '##6. Intellectual property',
    '-6.1 Deliverables. On payment, the Consultant assigns to the Nation the Deliverables prepared specifically for the Nation, except for the Consultant\'s pre-existing materials, tools, templates and know-how, which the Consultant retains and for which it grants the Nation a non-exclusive licence to use them as part of the Deliverables.',
    '-6.2 Feedback. If the Nation provides suggestions or feedback, the Consultant may use them to improve its services without obligation, provided doing so never incorporates Nation Data.',
    '##7. Warranties and liability',
    '-7.1 Warranty. The Consultant warrants that it will perform the Services with reasonable skill and care. Except as stated in this Agreement, the Services are provided without other warranties, express or implied.',
    '-7.2 Limitation. Except for a party\'s breach of confidentiality or either party\'s gross negligence or wilful misconduct: neither party is liable for indirect, incidental, special or consequential damages, or loss of profits or revenue; and each party\'s total aggregate liability under this Agreement is limited to the Fees paid or payable by the Nation in the twelve (12) months preceding the event giving rise to the claim.',
    '##8. Term and termination',
    '-8.1 Term. This Agreement begins on the Effective Date and continues until terminated. It governs each Work Request accepted under it.',
    '-8.2 Termination for convenience. Either party may terminate this Agreement on thirty (30) days\' written notice. The Nation remains responsible for Services performed, and non-cancellable commitments made, up to the termination date.',
    '-8.3 Termination for cause. Either party may terminate immediately if the other materially breaches this Agreement and fails to cure within thirty (30) days of written notice describing the breach.',
    '-8.4 Effect. On termination, the Consultant will deliver work in progress and the Nation will pay for Services performed to the termination date. Sections 5, 6, 7 and this Section survive.',
    '##9. General',
    '-Independent agreement. This Agreement stands on its own and governs only the professional and advisory Services described in it. It is not affected by, and does not affect, any other agreement between the parties, and terminating any other agreement does not terminate this one unless the parties agree in writing.',
    '-Assignment. Neither party may assign this Agreement without the other\'s written consent, except the Consultant may assign it to a corporation it forms to carry on its consulting business, or in connection with a merger or sale of that business, with written notice to the Nation.',
    '-Force majeure. Neither party is liable for delay or failure caused by events beyond its reasonable control, provided it uses reasonable efforts to mitigate.',
    '-Notices. Notices must be in writing and delivered to the contacts listed in Schedule A (email is sufficient, with confirmation of receipt for termination or breach notices).',
    '-Entire agreement. This Agreement (including its Schedules and each Work Request) is the entire agreement between the parties for the Services and supersedes prior discussions. Amendments must be in writing and signed by both parties.',
    '-Governing law. This Agreement is governed by the laws of the Province of Ontario and the federal laws of Canada applicable in it, without prejudice to the Nation\'s inherent and treaty rights, which are not affected by this Agreement.',
    '-Counterparts. This Agreement may be signed in counterparts, including electronically.',
    '##10. Execution',
    'IN WITNESS WHEREOF, the parties have executed this Agreement by their duly authorized representatives as of the Effective Date. Each signatory confirms that they are authorized to bind the party for which they sign. Where the Nation\'s governance processes require it, the Nation\'s signature may be supported by a Band Council Resolution referenced below.',
    '@SIG|nation',
    '@SIG|provider',
    '##Schedule A - Services and Rate Card',
    'Prices are in Canadian dollars and match the Consultant\'s published schedule as of the Effective Date. Work is chargeable only when the Nation requests it in writing and the Consultant confirms it with an estimate.',
    '###Services available',
    '{{SERVICES}}',
    '###Rates',
    '|*Hourly professional services (consulting, data work, training, custom reports)|*{{FEE_HOURLY}} per hour',
    '|Billing increment|10 minutes',
    '|Travel time|{{FEE_TRAVEL_HR}} per hour (max 8 hrs per travel day)',
    '|Travel - mileage|{{TRAVEL_MILEAGE}}',
    '|Travel - meal per-diem|{{TRAVEL_MEALS}}',
    '|Travel expenses (other)|At cost - NJC Travel Directive, no markup',
    '|Fixed-price engagements|By written quote per Work Request',
    'All travel expenses - mileage, meal and incidental per-diems, transportation and accommodation - are reimbursed in accordance with the National Joint Council (NJC) Travel Directive rates in effect at the time of travel, at cost with no markup. Travel time is billed at the Schedule A travel rate.',
    '###Contacts',
    'Nation\'s primary contact for Work Requests and notices:',
    'Name: ____________________________   Email: ____________________________',
    'Consultant contact for notices: {{PROVIDER_NOTICE}}'
  ].join('\n');

  function _fmtDateLong(){
    // Admin panel runs in a browser; Date is available here (unlike workflow scripts).
    var d = new Date();
    var mo = ['January','February','March','April','May','June','July','August','September','October','November','December'];
    return mo[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
  }

  // ---- Contract PDF renderer ---------------------------------------------------
  // Lays out a marker-formatted contract (AGREEMENT_TPL here; the reseller
  // agreement in reseller.js) in the same house style as the housing app's
  // contracts (notifications.js _makePdfDoc + _renderBlocksToPdf): A4, a header
  // band on every page (logo, party name + address left; document title +
  // reference right) over an accent rule, numbered clauses with a hanging
  // number gutter and run-in bold clause titles, proper signature blocks, and a
  // "Page X of Y" footer.
  //
  // Markers:  #title  %subtitle  >notice  ##section  ###sub-heading  -bullet
  //           (blank)=gap  @SIG|key  -> signature block from o.sigs[key]
  // Inline:   "1.2 Title. text" gets a number gutter + bold title;
  //           '-"Term" means' bolds the defined term; "[ ]" draws a checkbox.
  // o: { headerTitle, headerSubtitle, partyName, partyLine, partyContact, logo
  //      (PNG data URL), footerLeft, draft (DRAFT watermark), breakBefore(h),
  //      sigs: { key: { label, party, name, title, date, image, extra[] } } }
  function renderMarkerPdf(tpl, o){
    o = o || {};
    var doc = new window.jspdf.jsPDF({ unit: 'mm', format: 'a4', compress: true });
    var W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
    var mL = 18, mR = 18, mT = 31, mB = 20, cW = W - mL - mR, y = mT;
    var INK = [24, 24, 22], BODY = [40, 40, 38], MUTED = [118, 118, 110], ACCENT = [248, 228, 26];
    var SZ = 9.5, LH = 4.6, BOX = '\u0001', CBOX = '\u0002';
    function font(style, size, col){ doc.setFont('helvetica', style || 'normal'); doc.setFontSize(size || SZ); var cc = col || BODY; doc.setTextColor(cc[0], cc[1], cc[2]); }
    function header(){
      if (o.draft){ // faint diagonal watermark, drawn first so text sits on top
        doc.setFont('helvetica', 'bold'); doc.setFontSize(96); doc.setTextColor(241, 240, 234);
        doc.text('DRAFT', W / 2 - 52, H / 2 + 40, { angle: 45 });
      }
      var tx = mL;
      if (o.logo){ try { doc.addImage(o.logo, 'PNG', mL, 8, 12, 12); tx = mL + 15; } catch (e){} }
      font('bold', 8.5, INK); doc.text(String(o.partyName || '').toUpperCase(), tx, 12);
      font('normal', 7, MUTED);
      if (o.partyLine) doc.text(String(o.partyLine), tx, 16);
      if (o.partyContact) doc.text(String(o.partyContact), tx, 19.5);
      font('bold', 9, INK); doc.text(String(o.headerTitle || ''), W - mR, 12, { align: 'right' });
      font('normal', 7, MUTED); if (o.headerSubtitle) doc.text(String(o.headerSubtitle), W - mR, 16, { align: 'right' });
      doc.setDrawColor(ACCENT[0], ACCENT[1], ACCENT[2]); doc.setLineWidth(0.7); doc.line(mL, 24, W - mR, 24);
    }
    function newPage(){ doc.addPage(); header(); y = mT; }
    // Width WITHOUT kerning: jsPDF's getTextWidth applies kerning pairs ("Te",
    // "y,") but text() draws unkerned glyphs, so kerned widths make words
    // overrun the following space ("Territory.The").
    function tw(str){ return doc.getStringUnitWidth(str, { kerning: {} }) * doc.internal.getFontSize() / doc.internal.scaleFactor; }
    function ensure(h){ if (y + h > H - mB) newPage(); }

    // Rich-text wrap: segments [{t, b}] -> lines of tokens with widths.
    function wrap(segs, width, size){
      var lines = [{ toks: [], w: 0 }];
      segs.forEach(function(sg){
        String(sg.t).replace(/\[ \]/g, BOX).replace(/\[x\]/g, CBOX).split(/(\s+)/).forEach(function(p){
          if (!p) return;
          var sp = /^\s+$/.test(p);
          doc.setFont('helvetica', sg.b ? 'bold' : 'normal'); doc.setFontSize(size);
          var w = (p === BOX || p === CBOX) ? 3.6 : tw(sp ? ' ' : p);
          var cur = lines[lines.length - 1];
          if (sp){ if (cur.toks.length) { cur.toks.push({ sp: true, w: w }); cur.w += w; } return; }
          if (cur.w + w > width && cur.toks.length){
            while (cur.toks.length && cur.toks[cur.toks.length - 1].sp){ cur.w -= cur.toks.pop().w; }
            cur = { toks: [], w: 0 }; lines.push(cur);
          }
          cur.toks.push({ t: p, b: sg.b, w: w }); cur.w += w;
        });
      });
      var last = lines[lines.length - 1];
      while (last.toks.length && last.toks[last.toks.length - 1].sp){ last.w -= last.toks.pop().w; }
      return lines;
    }
    // Draw wrapped lines at x; justify all but the last line (book-style body).
    function draw(lines, x, width, size, col, justify){
      lines.forEach(function(ln, i){
        ensure(LH);
        var spaces = ln.toks.filter(function(t){ return t.sp; }).length;
        var extra = (justify && i < lines.length - 1 && spaces) ? (width - ln.w) / spaces : 0;
        var cx = x, by = y + 3.4;
        ln.toks.forEach(function(tk){
          if (tk.sp){ cx += tk.w + extra; return; }
          if (tk.t === BOX){ doc.setDrawColor(90); doc.setLineWidth(0.25); doc.rect(cx + 0.2, by - 2.7, 2.9, 2.9); cx += tk.w; return; }
          if (tk.t === CBOX){ doc.setDrawColor(90); doc.setLineWidth(0.25); doc.rect(cx + 0.2, by - 2.7, 2.9, 2.9);
            doc.setLineWidth(0.5); doc.line(cx + 0.9, by - 1.2, cx + 1.6, by - 0.4); doc.line(cx + 1.6, by - 0.4, cx + 3.0, by - 2.6); cx += tk.w; return; }
          font(tk.b ? 'bold' : 'normal', size, col); doc.text(tk.t, cx, by); cx += tk.w;
        });
        y += LH;
      });
    }
    function para(segs, o2){
      o2 = o2 || {};
      var x = mL + (o2.indent || 0), w = cW - (o2.indent || 0);
      var lines = wrap(segs, w, o2.size || SZ);
      if (o2.keep) ensure(Math.min(lines.length, 3) * LH);
      if (o2.gutter){ ensure(LH); font(o2.gutterBold ? 'bold' : 'normal', o2.size || SZ, o2.gutterBold ? INK : BODY); doc.text(o2.gutter, mL + (o2.gutterX || 0), y + 3.4); }
      draw(lines, x, w, o2.size || SZ, o2.col, o2.justify !== false);
      y += o2.after == null ? 1.8 : o2.after;
    }
    // "3.1 Title. rest" -> [{bold title}, {rest}]; plain otherwise.
    function runIn(text){
      var m = /^([A-Z][^.,;:]{1,60}\.)\s+(.*)$/.exec(text);
      if (m && m[1].split(/\s+/).length <= 7) return [{ t: m[1] + ' ', b: true }, { t: m[2] }];
      return [{ t: text }];
    }
    function sigBlock(s){
      s = s || {};
      ensure(48); y += 2;
      font('bold', 7.5, MUTED); doc.text(String(s.label || '').toUpperCase(), mL, y + 3);
      font('bold', 10.5, INK); doc.text(doc.splitTextToSize(String(s.party || ''), cW)[0] || '', mL, y + 8.5);
      y += 12;
      var sigW = 92, colX = mL + sigW + 10, colW = W - mR - colX;
      // Signature (drawn image, typed name, or a blank line to sign on paper)
      var img = s.image || '';
      if (img.indexOf('data:image/') === 0){ try { doc.addImage(img, 'PNG', mL + 2, y, 62, 17); } catch (e){} }
      else if (img.indexOf('typed:') === 0){ doc.setFont('times', 'bolditalic'); doc.setFontSize(22); doc.setTextColor(20, 30, 70); doc.text(img.slice(6), mL + 3, y + 13); }
      doc.setDrawColor(150); doc.setLineWidth(0.3); doc.line(mL, y + 18, mL + sigW, y + 18);
      font('normal', 7, MUTED); doc.text('Signature' + (img.indexOf('data:image/') === 0 || img.indexOf('typed:') === 0 ? '  (signed electronically)' : ''), mL, y + 21.5);
      font('normal', 9.5, INK); if (s.date) doc.text(String(s.date), colX, y + 16.5);
      doc.line(colX, y + 18, colX + colW, y + 18); font('normal', 7, MUTED); doc.text('Date', colX, y + 21.5);
      y += 27;
      font('normal', 9.5, INK); if (s.name) doc.text(String(s.name), mL, y + 4);
      if (s.title) doc.text(doc.splitTextToSize(String(s.title), colW)[0], colX, y + 4);
      doc.line(mL, y + 5.5, mL + sigW, y + 5.5); doc.line(colX, y + 5.5, colX + colW, y + 5.5);
      font('normal', 7, MUTED); doc.text('Name', mL, y + 9); doc.text(String(s.titleCaption || 'Title'), colX, y + 9);
      y += 13;
      (s.extra || []).forEach(function(line){ ensure(9); font('normal', 9, BODY); doc.text(String(line), mL, y + 4); y += 7; });
      y += 4;
    }

    header();
    var prevTable = false;
    String(tpl).split('\n').forEach(function(line){
      if (prevTable && line.charAt(0) !== '|') y += 3;    // breathing room under a table
      prevTable = line.charAt(0) === '|';
      if (line === '') { y += 2.5; return; }
      if (line.indexOf('@SIG|') === 0) { sigBlock((o.sigs || {})[line.slice(5)]); return; }
      if (line.charAt(0) === '>') {                         // notice box
        font('italic', 8.5, [110, 82, 0]);
        var nl = doc.splitTextToSize(line.slice(1), cW - 10);
        var bh = nl.length * 4 + 5; ensure(bh + 4);
        doc.setFillColor(255, 251, 222); doc.rect(mL, y, cW, bh, 'F');
        doc.setFillColor(ACCENT[0], ACCENT[1], ACCENT[2]); doc.rect(mL, y, 1.4, bh, 'F');
        doc.text(nl, mL + 5, y + 4.6); y += bh + 5; return;
      }
      if (line.charAt(0) === '#' && line.charAt(1) !== '#') { // document title
        ensure(16); y += 2; font('bold', 17, INK);
        doc.splitTextToSize(line.slice(1), cW).forEach(function(t){ doc.text(t, W / 2, y + 6, { align: 'center' }); y += 7.5; });
        y += 1; return;
      }
      if (line.charAt(0) === '%') {                         // subtitle under the title
        font('normal', 10, MUTED); doc.text(line.slice(1), W / 2, y + 3.5, { align: 'center' });
        y += 7; doc.setDrawColor(215); doc.setLineWidth(0.2); doc.line(W / 2 - 30, y, W / 2 + 30, y); y += 7; return;
      }
      if (line.slice(0, 3) === '###') {                     // sub-heading
        var h3 = line.slice(3), m3 = /^(\d+(?:\.\d+)+)\s+(.*)$/.exec(h3);
        ensure(13); y += 1.5; font('bold', 10, INK);
        if (m3){ doc.text(m3[1], mL, y + 3.6); doc.text(doc.splitTextToSize(m3[2], cW - 11), mL + 11, y + 3.6); }
        else doc.text(doc.splitTextToSize(h3, cW), mL, y + 3.6);
        y += 6.4; return;
      }
      if (line.slice(0, 2) === '##') {                      // section heading
        var h2 = line.slice(2);
        if (o.breakBefore && o.breakBefore(h2) && y > mT + 1) newPage(); else { ensure(22); y += 4; }
        var m2 = /^(\d+)\.\s+(.*)$/.exec(h2);
        font('bold', 12, INK);
        if (m2){ doc.text(m2[1] + '.', mL, y + 4.4); doc.text(m2[2].toUpperCase(), mL + 11, y + 4.4); }
        else doc.text(h2.toUpperCase(), mL, y + 4.4);
        y += 6.2; doc.setDrawColor(222); doc.setLineWidth(0.25); doc.line(mL, y, W - mR, y); y += 3.6; return;
      }
      if (line.charAt(0) === '-') {                         // bullet / numbered item / checkbox
        var b = line.slice(1), mb = /^(\d+(?:\.\d+)+)\s+(.*)$/.exec(b), md = /^("[^"]+")(.*)$/.exec(b);
        if (/^\[ \]/.test(b)) { para([{ t: b }], { indent: 6, after: 1.4, justify: false }); return; }
        if (mb) { para(runIn(mb[2]), { indent: 11, gutter: mb[1], gutterX: 0, after: 1.4 }); return; }
        if (md) { para([{ t: md[1], b: true }, { t: md[2] }], { indent: 6, gutter: '•', gutterX: 1.5, after: 1.4 }); return; }
        para([{ t: b }], { indent: 6, gutter: '•', gutterX: 1.5, after: 1.4 }); return;
      }
      if (line.charAt(0) === '|') {                         // two-column table row: |label|amount ('*' = bold)
        var cells = line.slice(1).split('|'), lab = cells[0] || '', val = cells[1] || '';
        var bold = lab.charAt(0) === '*'; lab = lab.replace(/^\*/, ''); val = val.replace(/^\*/, '');
        font(bold ? 'bold' : 'normal', 9.5, bold ? INK : BODY);
        // Give the value its own right-hand column sized to its content (capped
        // at 60% of the row), wrap BOTH sides, and height the row by the taller
        // column -- a long value (e.g. the mileage/meal-per-diem rates) now
        // wraps instead of overrunning the label on the left.
        var gap = 8;
        var valW = Math.min(Math.max(doc.getTextWidth(val) + 2, 30), cW * 0.6);
        var labW = cW - valW - gap;
        var ll = doc.splitTextToSize(lab, labW), vl = doc.splitTextToSize(val, valW);
        var rh = Math.max(ll.length, vl.length) * LH + 2.2; ensure(rh);
        if (bold && /amount/i.test(val)) { doc.setFillColor(245, 245, 240); doc.rect(mL, y, cW, rh, 'F'); }
        doc.text(ll, mL + 2, y + 3.6); doc.text(vl, W - mR - 2, y + 3.6, { align: 'right' });
        y += rh; doc.setDrawColor(228); doc.setLineWidth(0.2); doc.line(mL, y, W - mR, y); return;
      }
      var mc = /^(\d+(?:\.\d+)+)\s+(.*)$/.exec(line);       // numbered clause with run-in title
      if (mc) { para(runIn(mc[2]), { indent: 11, gutter: mc[1], keep: true }); return; }
      var mdp = /^("[^"]+")(\s+(?:means|has|includes)\b.*)$/.exec(line); // definition paragraph: bold the term
      if (mdp) { para([{ t: mdp[1], b: true }, { t: mdp[2] }], {}); return; }
      // Fill-in lines (a run of underscores) are left-aligned, never justified
      // -- justifying stretches the words around the blanks into ragged gaps.
      if (/_{4,}/.test(line)) { para([{ t: line }], { justify: false }); return; }
      para([{ t: line }], {});
    });

    var pages = doc.internal.getNumberOfPages();
    for (var p = 1; p <= pages; p++){
      doc.setPage(p);
      doc.setDrawColor(205); doc.setLineWidth(0.2); doc.line(mL, H - 13, W - mR, H - 13);
      font('normal', 7.5, [140, 140, 134]);
      if (o.footerLeft) doc.text(String(o.footerLeft), mL, H - 8);
      doc.text('Page ' + p + ' of ' + pages, W - mR, H - 8, { align: 'right' });
    }
    return doc;
  }
  // The Nation Pathways app icon as a PNG data URL for contract headers (cached).
  var _logoData = null;
  async function loadLogoDataUrl(){
    if (_logoData !== null) return _logoData;
    // Prefer the uploaded Provider logo (platform_owner.logo); fall back to the
    // static app icon so invoices / contracts still carry a mark if none is set.
    try {
      var ow = await loadProviderOwner();
      if (ow && typeof ow.logo === 'string' && /^data:image\//.test(ow.logo)){ _logoData = ow.logo; return _logoData; }
    } catch (e){}
    try {
      var blob = await (await fetch('icon-192.png')).blob();
      _logoData = await new Promise(function(res){ var fr = new FileReader(); fr.onload = function(){ res(String(fr.result || '')); }; fr.onerror = function(){ res(''); }; fr.readAsDataURL(blob); });
    } catch (e){ _logoData = ''; }
    return _logoData;
  }
  // Drop the cached Owner + logo so the next PDF re-reads platform_owner (called
  // from reseller.js after the Owner — incl. its logo — is saved).
  function clearOwnerCache(){ _logoData = null; _provOwner = undefined; }

  // ---- Owner (software owner / "Provider") ---------------------------------
  // One record in platform_owner (supabase/platform/reseller.sql), edited in
  // Resellers -> Owner. It names the Provider on the subscription agreement and
  // the Owner on reseller agreements, so a change of owner (e.g. incorporation)
  // flows to every newly generated contract.
  var ENTITY_TYPES = [
    ['individual', 'Individual'], ['sole_prop', 'Sole proprietorship'], ['corporation', 'Corporation'],
    ['partnership', 'Partnership'], ['first_nation', 'First Nation'], ['nonprofit', 'Non-profit corporation'], ['other', 'Other organization']
  ];
  var PROVINCES = [
    ['AB','Alberta'],['BC','British Columbia'],['MB','Manitoba'],['NB','New Brunswick'],['NL','Newfoundland and Labrador'],
    ['NS','Nova Scotia'],['NT','Northwest Territories'],['NU','Nunavut'],['ON','Ontario'],['PE','Prince Edward Island'],
    ['QC','Quebec'],['SK','Saskatchewan'],['YT','Yukon']
  ];
  function provinceName(code){ for (var i = 0; i < PROVINCES.length; i++){ if (PROVINCES[i][0] === code) return PROVINCES[i][1]; } return code || ''; }
  function fmtPartyAddress(p){
    if (!p) return '';
    var cityLine = [p.city, [provinceName(p.province), p.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    return [p.street, cityLine, p.country].filter(Boolean).join(', ');
  }
  // Display name: legal name plus trade name ("X, operating as \"Y\"").
  function partyName(p){ return p ? (p.legal_name || '') + (p.operating_as ? ', operating as "' + p.operating_as + '"' : '') : ''; }
  // Full contract recital: name + entity description + address.
  function partyRecital(p){
    if (!p) return '';
    var t = p.entity_type || 'individual', j = p.jurisdiction ? ' under the laws of ' + p.jurisdiction : '';
    var kind = ({ individual: 'an individual', sole_prop: 'a sole proprietorship', corporation: 'a corporation incorporated' + (j || ''),
      partnership: 'a partnership formed' + (j || ''), first_nation: 'a First Nation', nonprofit: 'a non-profit corporation incorporated' + (j || ''),
      other: 'an organization' })[t] || 'an organization';
    if (t === 'corporation' && !j) kind = 'a corporation';
    if (t === 'nonprofit' && !j) kind = 'a non-profit corporation';
    if (t === 'partnership' && !j) kind = 'a partnership';
    var addr = fmtPartyAddress(p);
    var where = t === 'individual' ? ' with an address at ' : ' with its principal office at ';
    return p.legal_name + ', ' + kind + (p.operating_as ? ' operating as "' + p.operating_as + '"' : '') + (addr ? where + addr : '');
  }
  async function loadOwner(){
    try {
      var r = await api('GET', '/platform_owner?id=eq.1&select=*');
      if (!r.ok) return null;
      var rows = await r.json(); var row = (rows && rows[0]) || null;
      // Stamp the live hourly rate from the row (single source for feePrice), so
      // contracts + the time log pick up a saved rate whenever the owner loads.
      if (row && row.hourly_rate != null && isFinite(Number(row.hourly_rate)) && Number(row.hourly_rate) > 0) _hourlyRate = Number(row.hourly_rate);
      return row;
    } catch (e){ return null; }
  }
  // Ensure the hourly rate is loaded (cached via loadProviderOwner).
  async function _ensureHourlyLoaded(){ try { await loadProviderOwner(); } catch (e){} return _hourlyRate; }
  // Cached Owner record for the invoice "from" block, so the business name /
  // address / phone / email on invoices are edited in ONE place (Resellers ->
  // Owner), the same record the subscription agreement uses. undefined = not
  // loaded yet; null = loaded, none on file (falls back to PROVIDER constants).
  var _provOwner;
  async function loadProviderOwner(){
    if (_provOwner !== undefined) return _provOwner;
    try { _provOwner = await loadOwner(); } catch (e){ _provOwner = null; }
    return _provOwner;
  }

  function buildAgreementPdf(nationName, address, owner, logo, sub){
    // Provider details come from the Owner record; the fallbacks keep the
    // agreement generating if reseller.sql hasn't been run yet.
    var o = owner || { legal_name: 'Proctor Solutions', operating_as: PROVIDER.name, signatory_name: 'Kevin Proctor', signatory_title: 'Founder', email: PROVIDER.email };
    // Per-nation subscription terms (Subscription Details tab) auto-fill
    // Schedule A. Unset terms fall back to the hand-fill blanks/empty boxes.
    sub = (sub && typeof sub === 'object') ? sub : {};
    var _h = Number(sub.homes) > 0 ? Number(sub.homes) : null;
    var tpl = AGREEMENT_TPL
      .replace(/\{\{PROVIDER_PARTY\}\}/g, owner ? partyRecital(o) : partyName(o))
      .replace(/\{\{PROVIDER_NOTICE\}\}/g, (o.signatory_name || o.legal_name || '') + ' - ' + (o.email || PROVIDER.email))
      .replace(/\{\{FEE_BANDS\}\}/g, function(){ return [
        '-Subscription is a base platform fee of ' + feeFmt(FLAT_PLAN.base) + ' per year, plus ' + feeFmt(FLAT_PLAN.perHomeMo) + ' per home per month on every home the Nation manages.',
        "-Nation's current home count: " + (_h != null ? _h : '______') + " homes.",
        '-Annual subscription = ' + feeFmt(FLAT_PLAN.base) + ' + (home count x ' + feeFmt(FLAT_PLAN.perHomeMo) + ' x 12 months) = ' + (_h != null ? feeFmt(flatSubAnnual(_h)) : '$______') + ' per year.',
        '-Monthly billing option: that annual subscription / 12, plus 10%' + (_h != null ? ', = ' + feeFmt(flatSubMonthly(_h)) + ' per month' : '') + ', billed monthly.'
      ].join('\n'); })
      .replace(/\{\{FEE_SETUP\}\}/g, function(){ return 'a base fee of ' + feeFmt(FLAT_PLAN.setupBase) + ' plus ' + feeFmt(FLAT_PLAN.setupPerHome) + ' per home (one-time), including onboarding and training -- for the Nation\'s current home count, ' + feeFmt(FLAT_PLAN.setupBase) + ' + (home count x ' + feeFmt(FLAT_PLAN.setupPerHome) + ') = ' + (_h != null ? feeFmt(flatSetup(_h)) : '$______'); })
      .replace(/\{\{FEE_AI\}\}/g, function(){ return feeFmt(feePrice('AI Staff Assistant (per month)')); })
      .replace(/\{\{FEE_AI_OVER\}\}/g, function(){ return feeFmt(feePrice('AI tokens beyond the included 3,000,000 (per additional 1,000,000)')); })
      .replace(/\{\{FEE_SMS\}\}/g, function(){ return feeFmt(feePrice('Text-message notifications (per month, incl. 500 texts)')); })
      .replace(/\{\{FEE_HOURLY\}\}/g, function(){ return feeFmt(feePrice('Consulting / data cleanup / training / custom reports (per hour, 10-min incr.)')); })
      .replace(/\{\{FEE_TRAVEL_HR\}\}/g, function(){ return feeFmt(feePrice('Travel time (per hour, max 8 hrs/travel day)')); })
      .replace(/\{\{NATION\}\}/g, nationName)
      .replace(/\{\{ADDRESS\}\}/g, address || '______________________________')
      .replace(/\{\{DATE\}\}/g, _fmtDateLong());
    // Pre-tick Schedule A choices from the saved subscription terms. Each box
    // stays "[ ]" when its term is unset, so an unconfigured nation still prints
    // the hand-fill contract. "[x]" renders as a checked box (renderMarkerPdf).
    function _ck(on){ return on ? '[x]' : '[ ]'; }
    if (sub.cadence === 'annual' || sub.cadence === 'monthly') {
      tpl = tpl.replace('[ ] Annual (invoiced', _ck(sub.cadence === 'annual') + ' Annual (invoiced')
               .replace('[ ] Monthly (billed', _ck(sub.cadence === 'monthly') + ' Monthly (billed');
    }
    if (typeof sub.ai === 'boolean')  tpl = tpl.replace('[ ] AI Staff Assistant', _ck(sub.ai) + ' AI Staff Assistant');
    if (typeof sub.sms === 'boolean') tpl = tpl.replace('[ ] Text-message notifications', _ck(sub.sms) + ' Text-message notifications');
    if (sub.emailMethod === 'm365' || sub.emailMethod === 'provider') {
      tpl = tpl.replace("[ ] Nation's own Microsoft 365", _ck(sub.emailMethod === 'm365') + " Nation's own Microsoft 365")
               .replace('[ ] Provider-managed transactional', _ck(sub.emailMethod === 'provider') + ' Provider-managed transactional');
    }
    var _ty = Number(sub.termYears) > 0 ? Number(sub.termYears) : null;
    if (_ty != null) {
      if (_ty === 1) tpl = tpl.replace('[ ] One (1) year', '[x] One (1) year');
      else tpl = tpl.replace('[ ] Other: ______________', '[x] Other: ' + _ty + ' years');
    }
    if (sub.contactName || sub.contactEmail) {
      tpl = tpl.replace('name ____________________ email ____________________',
        'name ' + (sub.contactName || '____________________') + ' email ' + (sub.contactEmail || '____________________'));
    }
    var prov = partyName(o).replace(/"/g, '');
    return renderMarkerPdf(tpl, {
      headerTitle: 'Software Subscription Agreement', headerSubtitle: nationName,
      partyName: o.operating_as || o.legal_name, partyLine: owner ? fmtPartyAddress(o) : (PROVIDER.addr1 + ', ' + PROVIDER.addr2),
      partyContact: [o.phone || PROVIDER.phone, o.email || PROVIDER.email].filter(Boolean).join('  |  '),
      logo: logo, footerLeft: 'Software Subscription Agreement - ' + nationName + ' - Confidential',
      breakBefore: function(h){ return h.indexOf('Schedule ') === 0 || h.indexOf('17. Execution') === 0; },
      sigs: {
        nation:   { label: 'For the Nation', party: nationName, extra: ['Band Council Resolution No. (if applicable): ____________________'] },
        provider: { label: 'For the Provider', party: prov, name: o.signatory_name || o.legal_name || '',
                    title: (o.signatory_title || '') + (o.operating_as && o.signatory_title ? ', ' + o.operating_as : '') }
      }
    });
  }

  // Services bullets for the Consulting SLA's Schedule A, generated from the
  // Consulting & advisory branch of SVC_TREE so the contract's service list and
  // the time-log categories stay in sync (one source).
  function _slaServicesList(){
    var consult = (SVC_TREE || []).filter(function(n){ return /consult/i.test(n.label); })[0] || SVC_TREE[0];
    var out = [];
    (consult && consult.children || []).forEach(function(c){
      if (c.key === 'other_consult'){ out.push('-Other professional services on request'); return; }
      if (c.children && c.children.length){
        var subs = c.children.filter(function(s){ return !/_gen$/.test(s.key || ''); }).map(function(s){ return s.label; });
        out.push('-' + c.label + (subs.length ? ' (' + subs.join(', ') + ')' : ''));
      } else out.push('-' + c.label);
    });
    return out.join('\n');
  }

  function buildConsultingSlaPdf(nationName, address, owner, logo){
    var o = owner || { legal_name: 'Proctor Solutions', operating_as: PROVIDER.name, signatory_name: 'Kevin Proctor', signatory_title: 'Founder', email: PROVIDER.email };
    var tpl = CONSULTING_SLA_TPL
      .replace(/\{\{PROVIDER_PARTY\}\}/g, owner ? partyRecital(o) : partyName(o))
      .replace(/\{\{PROVIDER_NOTICE\}\}/g, (o.signatory_name || o.legal_name || '') + ' - ' + (o.email || PROVIDER.email))
      .replace(/\{\{SERVICES\}\}/g, function(){ return _slaServicesList(); })
      .replace(/\{\{FEE_HOURLY\}\}/g, function(){ return feeFmt(feePrice('Consulting / data cleanup / training / custom reports (per hour, 10-min incr.)')); })
      .replace(/\{\{FEE_TRAVEL_HR\}\}/g, function(){ return feeFmt(feePrice('Travel time (per hour, max 8 hrs/travel day)')); })
      .replace(/\{\{TRAVEL_MILEAGE\}\}/g, function(){ return _slaMileageText(); })
      .replace(/\{\{TRAVEL_MEALS\}\}/g, function(){ return _slaMealsText(); })
      .replace(/\{\{NATION\}\}/g, nationName)
      .replace(/\{\{ADDRESS\}\}/g, address || '______________________________')
      .replace(/\{\{DATE\}\}/g, _fmtDateLong());
    var prov = partyName(o).replace(/"/g, '');
    return renderMarkerPdf(tpl, {
      headerTitle: 'Consulting Services Agreement', headerSubtitle: nationName,
      partyName: o.operating_as || o.legal_name, partyLine: owner ? fmtPartyAddress(o) : (PROVIDER.addr1 + ', ' + PROVIDER.addr2),
      partyContact: [o.phone || PROVIDER.phone, o.email || PROVIDER.email].filter(Boolean).join('  |  '),
      logo: logo, footerLeft: 'Consulting Services Agreement - ' + nationName + ' - Confidential',
      breakBefore: function(h){ return h.indexOf('Schedule ') === 0 || h.indexOf('10. Execution') === 0; },
      sigs: {
        nation:   { label: 'For the Nation', party: nationName, titleCaption: 'Title / Position' },
        provider: { label: 'For the Consultant', party: prov, titleCaption: 'Title / Position',
                    name: o.signatory_name || o.legal_name || '', title: o.signatory_title || '' }
      }
    });
  }


  // Persist the nation's mailing/office address to the registry row. The field
  // lives on the Agreement tab but had no save path before -- editing it (or
  // generating the agreement) never wrote it back, so it always reloaded blank.
  window.saveNationAgreementAddress = async function(id){
    var n = _nations.filter(function(x){ return String(x.id) === String(id); })[0];
    if (!n){ setMsg('cn-agr-msg', 'Nation not loaded.'); return; }
    var addr = ((document.getElementById('cn-agr-addr') || {}).value || '').trim();
    setMsg('cn-agr-msg', 'Saving...', 'ok');
    var r = await api('PATCH', '/nations?id=eq.' + encodeURIComponent(id),
      { office_address: addr || null, updated_at: new Date().toISOString() }, 'return=minimal');
    if (r.ok){
      n.office_address = addr;                       // keep the in-memory row in sync
      await audit('nation_address_saved', n.subdomain || String(id), addr || '(cleared)');
      setMsg('cn-agr-msg', 'Mailing address saved.', 'ok');
    } else {
      var t = await r.text();
      setMsg('cn-agr-msg', /office_address|column|schema cache/i.test(t)
        ? 'Save failed: the nations.office_address column is missing. Run supabase/platform/nation_office_address.sql on the platform project, then try again.'
        : ('Could not save the address: ' + t));
    }
  };

  // Recompute the subscription-terms summary (Annual/Monthly/Setup) from the
  // Homes field, live as it changes.
  function _recomputeSubSummary(){
    var out = document.getElementById('cn-sub-summary'); if (!out) return;
    var f = document.getElementById('cn-sub-homes-fld');
    var h = f ? parseInt(f.value, 10) : NaN;
    out.innerHTML = (!isNaN(h) && h > 0)
      ? ('Annual ' + feeFmt(flatSubAnnual(h)) + ' &middot; Monthly ' + feeFmt(flatSubMonthly(h)) + ' &middot; Setup ' + feeFmt(flatSetup(h)))
      : 'Enter the home count to compute the subscription, monthly and setup amounts.';
  }
  window._recomputeSubSummary = _recomputeSubSummary;

  // Populate the "Homes managed" field from the nation's app-reported home count
  // (nation_usage.units_count -- the same count the Dynamic pricing toggle uses).
  // Auto-fills when the field is empty; otherwise shows a "Use this count" sync.
  async function _wireSubHomes(sub){
    var f = document.getElementById('cn-sub-homes-fld'); if (!f) return;
    f.addEventListener('input', _recomputeSubSummary);
    var hint = document.getElementById('cn-sub-homes-hint'); if (!hint) return;
    var reported = null;
    try {
      var r = await api('GET', '/nation_usage?subdomain=eq.' + encodeURIComponent(sub) + '&select=units_count');
      var rows = r.ok ? await r.json().catch(function(){ return []; }) : [];
      if (rows[0] && rows[0].units_count != null) reported = Number(rows[0].units_count);
    } catch (e){ /* best-effort */ }
    if (reported == null || isNaN(reported)){
      hint.innerHTML = '<span style="color:var(--muted);">No home count reported by the app yet (a manager opens Settings &rarr; Nation).</span>';
      return;
    }
    if (!String(f.value || '').trim()){ f.value = reported; _recomputeSubSummary(); }
    var inSync = String(f.value).trim() === String(reported);
    hint.innerHTML = 'App reports <b>' + reported + '</b> homes.'
      + (inSync ? ' <span style="color:var(--ok);">In sync.</span>'
                : ' <span data-act="sub-use-homes" data-homes="' + reported + '" style="color:var(--accent);font-weight:700;cursor:pointer;text-decoration:underline;">Use this count</span>');
  }
  window._wireSubHomes = _wireSubHomes;

  // Save the per-nation subscription terms (Subscription Details tab) to
  // nations.subscription jsonb; buildAgreementPdf reads n.subscription to
  // auto-fill Schedule A. Mirrors saveNationAgreementAddress.
  window.saveNationSubscription = async function(id){
    var n = _nations.filter(function(x){ return String(x.id) === String(id); })[0];
    if (!n){ setMsg('cn-sub-msg', 'Nation not loaded.'); return; }
    var val = function(k){ var e = document.getElementById(k); return e ? (e.value || '') : ''; };
    var chk = function(k){ var e = document.getElementById(k); return !!(e && e.checked); };
    var homes = parseInt(val('cn-sub-homes-fld'), 10);
    var term  = parseInt(val('cn-sub-term'), 10);
    var sub = {
      homes:        (!isNaN(homes) && homes >= 0) ? homes : null,
      cadence:      val('cn-sub-cadence') || null,
      emailMethod:  val('cn-sub-email') || null,
      termYears:    (!isNaN(term) && term > 0) ? term : null,
      ai:           chk('cn-sub-ai'),
      sms:          chk('cn-sub-sms'),
      contactName:  val('cn-sub-contact-name').trim(),
      contactEmail: val('cn-sub-contact-email').trim()
    };
    setMsg('cn-sub-msg', 'Saving...', 'ok');
    var r = await api('PATCH', '/nations?id=eq.' + encodeURIComponent(id),
      { subscription: sub, updated_at: new Date().toISOString() }, 'return=minimal');
    if (r.ok){
      n.subscription = sub;
      await audit('nation_subscription_saved', n.subdomain || String(id), (sub.homes != null ? sub.homes + ' homes' : 'no home count'));
      setMsg('cn-sub-msg', 'Subscription details saved. They auto-fill the agreement PDF on the Agreement tab.', 'ok');
    } else {
      var t = await r.text();
      setMsg('cn-sub-msg', /subscription|column|schema cache/i.test(t)
        ? 'Save failed: the nations.subscription column is missing. Run supabase/platform/nation_subscription.sql on the platform project (Fleet Migrations -> platform mode), then try again.'
        : ('Could not save: ' + t));
    }
  };

  window.generateNationAgreement = function(id){
    var n = _nations.filter(function(x){ return String(x.id) === String(id); })[0];
    if (!n){ setMsg('cn-agr-msg', 'Nation not loaded.'); return; }
    var name = ((document.getElementById('cn-agr-name') || {}).value || n.display_name || '').trim();
    var addr = ((document.getElementById('cn-agr-addr') || {}).value || '').trim();
    if (!name){ setMsg('cn-agr-msg', 'Enter the nation legal name.'); return; }
    setMsg('cn-agr-msg', 'Generating...', 'ok');
    ensureJsPdf(async function(){
      try {
        // Persist the address alongside generation so it isn't lost between
        // sessions (best-effort; a missing column must not block the PDF).
        if (addr !== (n.office_address || '')){
          try {
            var pr = await api('PATCH', '/nations?id=eq.' + encodeURIComponent(id),
              { office_address: addr || null, updated_at: new Date().toISOString() }, 'return=minimal');
            if (pr.ok) n.office_address = addr;
          } catch (_e){ /* keep generating even if the save fails */ }
        }
        var doc = buildAgreementPdf(name, addr, await loadOwner(), await loadLogoDataUrl(), n.subscription);
        var safe = name.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
        var fname = 'Subscription-Agreement-' + safe + '.pdf';
        var blob = doc.output('blob');
        var viewUrl = URL.createObjectURL(blob);
        doc.save(fname);                                   // download for immediate use
        await uploadDoc(n.subdomain, new File([blob], fname, { type: 'application/pdf' }), 'agreement');
        setMsgWithView('cn-agr-msg', 'Generated and saved to the document library.', viewUrl);
        renderNationDocsCard(n.subdomain);
      } catch (e){ setMsg('cn-agr-msg', 'Could not generate: ' + String(e && e.message || e)); }
    }, function(){ setMsg('cn-agr-msg', 'Could not load the PDF generator (offline?).'); });
  };

  // Consulting Services Agreement -- same party details + doc library as the
  // subscription agreement, governing the hourly / fixed-price consulting work.
  window.generateConsultingSla = function(id){
    var n = _nations.filter(function(x){ return String(x.id) === String(id); })[0];
    if (!n){ setMsg('cn-agr-msg', 'Nation not loaded.'); return; }
    var name = ((document.getElementById('cn-agr-name') || {}).value || n.display_name || '').trim();
    var addr = ((document.getElementById('cn-agr-addr') || {}).value || '').trim();
    if (!name){ setMsg('cn-agr-msg', 'Enter the nation legal name.'); return; }
    setMsg('cn-agr-msg', 'Generating...', 'ok');
    ensureJsPdf(async function(){
      try {
        if (addr !== (n.office_address || '')){
          try {
            var pr = await api('PATCH', '/nations?id=eq.' + encodeURIComponent(id),
              { office_address: addr || null, updated_at: new Date().toISOString() }, 'return=minimal');
            if (pr.ok) n.office_address = addr;
          } catch (_e){ /* keep generating even if the save fails */ }
        }
        await _njcEnsureLoaded();   // so Schedule A prints the current travel rate schedule
        var doc = buildConsultingSlaPdf(name, addr, await loadOwner(), await loadLogoDataUrl());
        var safe = name.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '');
        var fname = 'Consulting-Services-Agreement-' + safe + '.pdf';
        var blob = doc.output('blob');
        var viewUrl = URL.createObjectURL(blob);
        doc.save(fname);
        await uploadDoc(n.subdomain, new File([blob], fname, { type: 'application/pdf' }), 'agreement');
        setMsgWithView('cn-agr-msg', 'Generated and saved to the document library.', viewUrl);
        renderNationDocsCard(n.subdomain);
      } catch (e){ setMsg('cn-agr-msg', 'Could not generate: ' + String(e && e.message || e)); }
    }, function(){ setMsg('cn-agr-msg', 'Could not load the PDF generator (offline?).'); });
  };

  // ---- Document library (control-plane Storage) ------------------------------
  function docPath(sub, filename){
    var safe = String(filename).replace(/[^a-z0-9._-]+/gi, '_');
    // No Math.random/Date entropy needed for uniqueness beyond time; use a short
    // random token from crypto (available in-browser) to avoid collisions.
    var tok = (self.crypto && self.crypto.randomUUID) ? self.crypto.randomUUID().slice(0, 8) : String(performance.now()).replace('.', '');
    return sub + '/' + tok + '_' + safe;
  }
  async function uploadDoc(sub, file, kind){
    var path = docPath(sub, file.name);
    var up = await fetch(STORE + '/object/' + DOC_BUCKET + '/' + encodeURI(path), {
      method: 'POST',
      headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': file.type || 'application/octet-stream' },
      body: file
    });
    if (!up.ok) { var t = await up.text(); throw new Error('upload failed: ' + t.slice(0, 120)); }
    var r = await api('POST', '/nation_documents', {
      subdomain: sub, name: file.name, path: path, kind: kind || 'other',
      size_bytes: file.size || null, uploaded_by: jwtEmail()
    }, 'return=minimal');
    if (!r.ok) throw new Error('metadata write failed');
    await audit('nation_doc_added', sub, file.name);
  }
  async function _signedDocUrl(path){
    var r = await fetch(STORE + '/object/sign/' + DOC_BUCKET + '/' + encodeURI(path), {
      method: 'POST',
      headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ expiresIn: 3600 })
    });
    if (!r.ok) return null;
    var d = await r.json();
    return (d && d.signedURL) ? d.signedURL : null;
  }
  // View: open inline in a new tab (PDFs/images render in the browser).
  window.viewNationDoc = async function(path){
    var s = await _signedDocUrl(path);
    if (s) window.open(STORE + s, '_blank', 'noopener'); else dlgAlert('Could not open the document.');
  };
  // Download: force a save via the &download flag on the signed URL.
  window.downloadNationDoc = async function(path, name){
    var s = await _signedDocUrl(path);
    if (!s){ dlgAlert('Could not create a download link.'); return; }
    var sep = s.indexOf('?') >= 0 ? '&' : '?';
    window.open(STORE + s + sep + 'download=' + encodeURIComponent(name || ''), '_blank', 'noopener');
  };
  window.deleteNationDoc = async function(id, path, sub){
    if (!(await dlgConfirm('Delete this document? This cannot be undone.', { title: 'Delete document', okText: 'Delete' }))) return;
    await fetch(STORE + '/object/' + DOC_BUCKET + '/' + encodeURI(path), {
      method: 'DELETE', headers: { apikey: ANON, Authorization: 'Bearer ' + getAT() }
    }).catch(function(){});
    var r = await api('DELETE', '/nation_documents?id=eq.' + encodeURIComponent(id), null, 'return=minimal');
    if (r.ok){ await audit('nation_doc_deleted', sub, path); renderNationDocsCard(sub); }
  };
  function _docKindLabel(k){ return ({ agreement: 'Agreement', bcr: 'BCR', other: 'Other' })[k] || (k || 'Other'); }
  async function renderNationDocsCard(sub){
    var host = document.getElementById('cn-docs'); if (!host) return;
    var r = await api('GET', '/nation_documents?subdomain=eq.' + encodeURIComponent(sub) + '&order=uploaded_at.desc');
    var docs = r.ok ? await r.json().catch(function(){ return []; }) : [];
    if (!docs.length){ host.innerHTML = '<div class="empty">No documents yet.</div>'; return; }
    var rows = docs.map(function(d){
      var when = '';
      try { when = new Date(d.uploaded_at).toLocaleDateString(); } catch(e){}
      return '<tr>'
        + '<td><b>' + esc(d.name) + '</b></td>'
        + '<td style="font-size:11px;color:var(--muted);">' + esc(_docKindLabel(d.kind)) + '</td>'
        + '<td style="font-size:11px;color:var(--muted);">' + esc(when) + (d.uploaded_by ? ' &middot; ' + esc(d.uploaded_by) : '') + '</td>'
        + '<td><div class="row-actions">'
        +   '<button class="btn sm ghost" type="button" data-act="doc-view" data-path="' + esc(d.path) + '">View</button>'
        +   '<button class="btn sm ghost" type="button" data-act="doc-dl" data-path="' + esc(d.path) + '" data-name="' + esc(d.name) + '">Download</button>'
        +   '<button class="btn sm danger" type="button" data-act="doc-del" data-id="' + esc(d.id) + '" data-path="' + esc(d.path) + '" data-sub="' + esc(sub) + '">Delete</button>'
        + '</div></td></tr>';
    }).join('');
    host.innerHTML = '<table><thead><tr><th>Document</th><th>Type</th><th>Added</th><th></th></tr></thead><tbody>' + rows + '</tbody></table>';
  }
  // Logo uploader for the NIC branding card: reads the chosen image into a data
  // URI kept in a hidden input, saved to nations.logo. Preview shows the current
  // logo; the app applies it as the nation's brand mark.
  function wireLogoUpload(){
    var input = document.getElementById('cn-logo-file');
    var hidden = document.getElementById('cn-logo');
    var preview = document.getElementById('cn-logo-preview');
    var dz = document.getElementById('cn-logo-drop');
    var nameEl = document.getElementById('cn-logo-name');
    if (!preview) return;
    function paint(){ var v = (hidden && hidden.value) || ''; preview.style.backgroundImage = v ? 'url("' + v.replace(/"/g, '\\"') + '")' : ''; }
    paint();
    function handle(f){
      if (!f) return;
      if (nameEl) nameEl.textContent = f.name;
      var reader = new FileReader();
      reader.onload = function(){ if (hidden) hidden.value = String(reader.result || ''); paint(); };
      reader.readAsDataURL(f);
    }
    if (input) input.addEventListener('change', function(){ handle(input.files && input.files[0]); });
    // Drag-and-drop + click-to-choose, matching the Documents uploader.
    if (dz){
      function hot(on){ dz.style.borderColor = on ? 'var(--accent)' : 'var(--hair)'; dz.style.background = on ? 'var(--accent-light)' : 'var(--bg)'; }
      dz.addEventListener('click', function(){ if (input) input.click(); });
      ['dragenter','dragover'].forEach(function(ev){ dz.addEventListener(ev, function(e){ e.preventDefault(); e.stopPropagation(); hot(true); }); });
      ['dragleave','dragend'].forEach(function(ev){ dz.addEventListener(ev, function(e){ e.preventDefault(); e.stopPropagation(); hot(false); }); });
      dz.addEventListener('drop', function(e){ e.preventDefault(); e.stopPropagation(); hot(false); var files = e.dataTransfer && e.dataTransfer.files; if (files && files.length) handle(files[0]); });
    }
  }

  // Drag-and-drop + click-to-browse for the Documents uploader. Drag events
  // can't be delegated, so this is wired directly after Configure renders.
  function wireDocFileInput(){
    var input = document.getElementById('cn-doc-file');
    var dz = document.getElementById('cn-doc-drop');
    var nameEl = document.getElementById('cn-doc-name');
    if (!input || !dz) return;
    function hot(on){ dz.style.borderColor = on ? 'var(--accent)' : 'var(--hair)'; dz.style.background = on ? 'var(--accent-light)' : 'var(--bg)'; }
    async function handle(file){
      if (!file) return;
      var sub = input.getAttribute('data-sub');
      var kind = (document.getElementById('cn-doc-kind') || {}).value || 'other';
      if (nameEl) nameEl.textContent = file.name;
      setMsg('cn-doc-msg', 'Uploading ' + file.name + '...', 'ok');
      try { await uploadDoc(sub, file, kind); setMsg('cn-doc-msg', 'Uploaded.', 'ok'); if (nameEl) nameEl.textContent = ''; renderNationDocsCard(sub); }
      catch (e){ setMsg('cn-doc-msg', 'Upload failed: ' + String(e && e.message || e)); }
      input.value = '';
    }
    dz.addEventListener('click', function(){ input.click(); });
    input.addEventListener('change', function(){ handle(input.files && input.files[0]); });
    ['dragenter','dragover'].forEach(function(ev){ dz.addEventListener(ev, function(e){ e.preventDefault(); e.stopPropagation(); hot(true); }); });
    ['dragleave','dragend'].forEach(function(ev){ dz.addEventListener(ev, function(e){ e.preventDefault(); e.stopPropagation(); hot(false); }); });
    dz.addEventListener('drop', function(e){
      e.preventDefault(); e.stopPropagation(); hot(false);
      var files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) handle(files[0]);
    });
  }

  // ==========================================================================
  // Nation Information Card: summary, notes, invoices
  // ==========================================================================
  function _money(n, cur){ return (cur || 'CAD') === 'CAD' ? '$' + (Number(n) || 0).toFixed(2) : (Number(n) || 0).toFixed(2) + ' ' + cur; }
  function _sumLbl(t){ return '<div style="color:var(--muted);text-transform:uppercase;letter-spacing:.4px;font-size:10px;font-weight:700;">' + t + '</div>'; }

  // Pivot nation_usage.sms_breakdown (a flat [{event,status,count}] aggregate
  // pushed from the nation's hs_data_usage) into an event x status table so an
  // admin can see which notification events are texting and whether any fail.
  function _renderSmsBreakdown(bd){
    if (!Array.isArray(bd) || !bd.length){
      return '<div class="empty">No SMS activity reported yet. It fills in once a manager opens the nation app\'s Settings &rarr; Data &amp; Storage Usage panel (and only for nations that have texted).</div>';
    }
    var STAT = ['sent','delivered','failed','skipped_optout'];
    var LABEL = { sent:'Sent', delivered:'Delivered', failed:'Failed', skipped_optout:'Opt-out' };
    var byEvent = {}, extra = {};
    bd.forEach(function(r){
      var ev = (r && r.event) || '(none)', st = (r && r.status) || '(none)', n = Number((r && r.count) || 0);
      if (!byEvent[ev]) byEvent[ev] = {};
      byEvent[ev][st] = (byEvent[ev][st] || 0) + n;
      if (STAT.indexOf(st) < 0) extra[st] = true;
    });
    var cols = STAT.concat(Object.keys(extra).sort());
    var events = Object.keys(byEvent).sort();
    var totals = {};
    var head = '<tr><th style="text-align:left;">Event</th>'
      + cols.map(function(s){ return '<th style="text-align:right;">' + esc(LABEL[s] || s) + '</th>'; }).join('') + '</tr>';
    var body = events.map(function(ev){
      var cells = cols.map(function(s){
        var v = byEvent[ev][s] || 0; totals[s] = (totals[s] || 0) + v;
        if (!v) return '<td style="text-align:right;color:var(--muted);">&middot;</td>';
        var col = s === 'failed' ? 'var(--danger)' : (s === 'skipped_optout' ? 'var(--muted)' : '');
        return '<td style="text-align:right;' + (col ? 'color:' + col + ';font-weight:700;' : '') + '">' + v.toLocaleString('en-CA') + '</td>';
      }).join('');
      return '<tr><td style="font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;">' + esc(ev) + '</td>' + cells + '</tr>';
    }).join('');
    var totRow = '<tr style="font-weight:700;border-top:2px solid var(--hair);"><td>Total</td>'
      + cols.map(function(s){ return '<td style="text-align:right;">' + Number(totals[s] || 0).toLocaleString('en-CA') + '</td>'; }).join('') + '</tr>';
    return '<div style="overflow-x:auto;"><table style="width:100%;border-collapse:collapse;font-size:13px;">'
      + '<thead>' + head + '</thead><tbody>' + body + totRow + '</tbody></table></div>';
  }

  async function loadNicSummary(sub){
    try {
      var u = await api('GET', '/nation_usage?subdomain=eq.' + encodeURIComponent(sub));
      var usg = (u.ok ? await u.json().catch(function(){ return []; }) : [])[0];
      var el = document.getElementById('cn-sum-usage');
      if (el){
        el.style.color = usg ? '' : 'var(--muted)';
        el.innerHTML = usg
          ? esc(fmtBytes(usg.database_bytes)) + ' db &middot; ' + esc(fmtBytes(usg.storage_bytes)) + ' files'
          : 'not reported';
      }
      // Texts sent (this calendar month, and lifetime) from nation_usage. Shows
      // only when the nation has reported SMS counts (sms_log present); a nation
      // with no SMS set up reads muted "no SMS yet", a never-reported one "--".
      var sel = document.getElementById('cn-sum-sms');
      if (sel){
        var hasSms = usg && (usg.sms_month_count != null || usg.sms_lifetime_count != null);
        sel.style.color = hasSms ? '' : 'var(--muted)';
        sel.innerHTML = hasSms
          ? Number(usg.sms_month_count || 0).toLocaleString('en-CA') + ' this month'
            + (usg.sms_lifetime_count != null
                ? ' <span style="color:var(--muted);">&middot; ' + Number(usg.sms_lifetime_count).toLocaleString('en-CA') + ' lifetime</span>'
                : '')
          : (usg ? 'no SMS yet' : '&mdash;');
      }
      var ael = document.getElementById('cn-sms-activity');
      if (ael) ael.innerHTML = _renderSmsBreakdown(usg && usg.sms_breakdown);
    } catch(e){}
    try {
      var iv = await api('GET', '/nation_invoices?subdomain=eq.' + encodeURIComponent(sub) + '&select=total,amount_paid,status');
      var ivr = iv.ok ? await iv.json().catch(function(){ return []; }) : [];
      var out = ivr.filter(_invOwing).reduce(function(a, x){ return a + _invBalance(x); }, 0);
      var iel = document.getElementById('cn-sum-inv');
      if (iel){ iel.style.color = ''; iel.innerHTML = _money(out); }
    } catch(e){}
  }

  // ---- Notes -----------------------------------------------------------------
  async function renderNationNotes(sub){
    var host = document.getElementById('cn-notes'); if (!host) return;
    var r = await api('GET', '/nation_notes?subdomain=eq.' + encodeURIComponent(sub) + '&order=created_at.desc');
    var notes = r.ok ? await r.json().catch(function(){ return []; }) : [];
    if (!notes.length){ host.innerHTML = '<div class="empty">No notes yet.</div>'; return; }
    host.innerHTML = notes.map(function(nt){
      var when = ''; try { when = new Date(nt.created_at).toLocaleString(); } catch(e){}
      return '<div style="padding:8px 0;border-bottom:1px solid var(--line);">'
        + '<div style="font-size:13px;white-space:pre-wrap;">' + esc(nt.body) + '</div>'
        + '<div style="font-size:11px;color:var(--muted);margin-top:3px;">' + esc(nt.author || '') + (when ? ' &middot; ' + esc(when) : '') + '</div>'
        + '</div>';
    }).join('');
  }
  // Push a nation's Anthropic API key to its project's ANTHROPIC_API_KEY secret
  // via the control-plane set-nation-secret function. The key never persists in
  // the control plane or the browser beyond this call.
  window.saveNationAiKey = async function(sub){
    var el = document.getElementById('cn-ai-key');
    var key = (el && el.value || '').trim();
    if (!key){ setMsg('cn-ai-msg', 'Enter a key first.'); return; }
    if (key.length < 8){ setMsg('cn-ai-msg', 'That does not look like a valid key.'); return; }
    setMsg('cn-ai-msg', 'Applying to project...', 'ok');
    try {
      var r = await afetch(PBASE + '/functions/v1/set-nation-secret', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, name: 'ANTHROPIC_API_KEY', value: key })
      });
      var d = await r.json().catch(function(){ return {}; });
      if (!r.ok){ setMsg('cn-ai-msg', (d && d.error) ? ('Failed: ' + d.error + (d.detail ? ' (' + d.detail + ')' : '')) : ('Failed: HTTP ' + r.status)); return; }
      if (el) el.value = '';
      setMsg('cn-ai-msg', 'Key applied to the project (...' + esc(d.last4 || '') + '). AI chat will use it on the next request.', 'ok');
      await audit('nation_ai_key_set', sub, '...' + (d.last4 || ''));
    } catch (e){ setMsg('cn-ai-msg', 'Network error: ' + String(e).slice(0, 120)); }
  };

  // Email tab -> "Apply to project": write EMAIL_PROVIDER + From identity (and
  // the provider API key, when entered) onto the nation project's Edge Function
  // secrets through set-nation-secret's batch mode. Mirrors saveNationAiKey.
  window.applyNationEmailSecrets = async function(sub){
    var get = function(x){ return ((document.getElementById(x) || {}).value || '').trim(); };
    var provider = get('cn-em-provider') || 'graph';
    var from     = get('cn-em-from');
    var fromName = get('cn-em-from-name');
    var replyTo  = get('cn-em-reply');
    var key      = get('cn-em-key');
    var secrets = [{ name: 'EMAIL_PROVIDER', value: provider }];
    if (from)     secrets.push({ name: 'EMAIL_FROM',      value: from });
    if (fromName) secrets.push({ name: 'EMAIL_FROM_NAME', value: fromName });
    if (replyTo)  secrets.push({ name: 'EMAIL_REPLY_TO',  value: replyTo });
    if (key){
      if (provider === 'resend')        secrets.push({ name: 'RESEND_API_KEY',   value: key });
      else if (provider === 'sendgrid') secrets.push({ name: 'SENDGRID_API_KEY', value: key });
      else { setMsg('cn-em-msg', 'Graph does not use an API key here - clear the key field (GRAPH_* secrets are set in the Supabase dashboard).'); return; }
    }
    if ((provider === 'resend' || provider === 'sendgrid') && !from){
      setMsg('cn-em-msg', 'Enter a From address above first - ' + provider + ' needs EMAIL_FROM on a verified domain.'); return;
    }
    setMsg('cn-em-msg', 'Applying to project...', 'ok');
    try {
      var r = await afetch(PBASE + '/functions/v1/set-nation-secret', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, secrets: secrets })
      });
      var d = await r.json().catch(function(){ return {}; });
      if (!r.ok){ setMsg('cn-em-msg', (d && d.error) ? ('Failed: ' + d.error + (d.name ? ' (' + d.name + ')' : '') + (d.detail ? ' - ' + String(d.detail).slice(0,160) : '')) : ('Failed: HTTP ' + r.status)); return; }
      var kEl = document.getElementById('cn-em-key'); if (kEl) kEl.value = '';
      setMsg('cn-em-msg', 'Applied to the project: ' + (d.applied || []).join(', ') + '. Functions pick this up within about a minute.'
        + (key ? '' : ' (No API key entered - any existing key on the project is unchanged.)'), 'ok');
      await audit('nation_email_secrets_set', sub, (d.applied || []).join(', '));
    } catch (e){ setMsg('cn-em-msg', 'Network error: ' + String(e).slice(0, 120)); }
  };

  // SMS status line: which send-sms secret NAMES are already set on the
  // nation's project (set-nation-secret action 'status' -- names only, values
  // never leave the server). Reflects a Twilio setup done directly in the
  // Supabase dashboard, so blank fields don't read as "not configured".
  window.renderNationSmsStatus = async function(sub, supabaseUrl){
    var el = document.getElementById('cn-sms-status');
    if (!el) return;
    if (!supabaseUrl){ el.textContent = ''; return; }
    try {
      var r = await afetch(PBASE + '/functions/v1/set-nation-secret', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, action: 'status' })
      });
      var d = await r.json().catch(function(){ return {}; });
      if (!r.ok){ el.innerHTML = 'Could not read the project\'s secret status' + (d && d.error ? ' (' + esc(d.error) + ')' : '') + '.'; return; }
      var names = {}; (d.set_names || []).forEach(function(nm){ names[nm] = true; });
      // Real sender values come from the registry marker (nations.sms, written
      // when applied via this panel) -- the project only ever returns DIGESTS
      // of its secrets, so nothing from the project list is displayable.
      var cfg = d.sms_config || {};
      var mark = function(label, on, extra){ return label + ': ' + (on ? '<b style="color:var(--ok);">set' + (extra ? ' (' + esc(extra) + ')' : '') + '</b>' : '<span>not set</span>'); };
      var senderOk = !!(names.SMS_FROM || names.TWILIO_MESSAGING_SERVICE_SID);
      var allOk = !!(names.SMS_PROVIDER && names.TWILIO_ACCOUNT_SID && names.TWILIO_AUTH_TOKEN && senderOk);
      // Prefill the sender fields from the registry marker (only when empty,
      // so in-progress typing is never clobbered). Credentials never echo.
      var fromEl = document.getElementById('cn-sms-from');
      if (fromEl && !fromEl.value && cfg.from) fromEl.value = cfg.from;
      var msvcEl = document.getElementById('cn-sms-msvc');
      if (msvcEl && !msvcEl.value && cfg.messaging_service_sid) msvcEl.value = cfg.messaging_service_sid;
      el.innerHTML = 'Already on the project &mdash; '
        + mark('provider', names.SMS_PROVIDER) + ' &middot; '
        + mark('Account SID', names.TWILIO_ACCOUNT_SID, cfg.sid_last4 ? 'AC...' + cfg.sid_last4 : '') + ' &middot; '
        + mark('Auth Token', names.TWILIO_AUTH_TOKEN) + ' &middot; '
        + mark('sender', senderOk, cfg.from || cfg.messaging_service_sid) + '. '
        + (allOk
            ? '<b style="color:var(--ok);">SMS sending is configured.</b> Leave the fields blank to keep it.'
            : 'Fill in the missing fields and Apply (or set them in the nation project\'s dashboard).')
        + (d.sms_last_applied && d.sms_last_applied.at
            ? '<br/>Last applied from this panel: <b>' + esc(timeAgo(d.sms_last_applied.at)) + '</b>'
              + (d.sms_last_applied.detail ? ' &mdash; ' + esc(String(d.sms_last_applied.detail).slice(0, 160)) : '')
            : '');
    } catch (e){ el.textContent = ''; }
  };

  // SMS & Portal tab -> "Apply to project": write the Twilio secrets the
  // send-sms function reads onto the nation project via set-nation-secret's
  // batch mode. Mirrors applyNationEmailSecrets. SMS_PROVIDER=twilio is implied.
  window.applyNationSmsSecrets = async function(sub){
    var get = function(x){ return ((document.getElementById(x) || {}).value || '').trim(); };
    var sid   = get('cn-sms-sid');
    var token = get('cn-sms-token');
    var from  = get('cn-sms-from');
    var msvc  = get('cn-sms-msvc');
    if (!sid && !token && !from && !msvc){ setMsg('cn-sms-msg', 'Enter the Twilio Account SID, Auth Token, and a sender (number or Messaging Service SID) first.'); return; }
    if (from && msvc){ setMsg('cn-sms-msg', 'Set only ONE sender: a number (SMS_FROM) OR a Messaging Service SID, not both.'); return; }
    // Normalize to E.164: strip spaces/dashes/dots/parens, then add the +
    // (10-digit North American numbers get +1; 11 digits starting with 1 get
    // +). Numbers copied out of Twilio as "(249) 402-7630" just work.
    if (from && !/^\+/.test(from)){
      var digits = from.replace(/[^0-9]/g, '');
      if (digits.length === 10) from = '+1' + digits;
      else if (digits.length === 11 && digits.charAt(0) === '1') from = '+' + digits;
      else if (digits.length >= 8 && digits.length <= 15) from = '+' + digits;
      var fEl = document.getElementById('cn-sms-from'); if (fEl) fEl.value = from;
    } else if (from) {
      from = '+' + from.slice(1).replace(/[^0-9]/g, '');
      var fEl2 = document.getElementById('cn-sms-from'); if (fEl2) fEl2.value = from;
    }
    if (from && !/^\+[1-9]\d{7,14}$/.test(from)){ setMsg('cn-sms-msg', 'The sender number must be E.164, e.g. +17055551234.'); return; }
    var secrets = [{ name: 'SMS_PROVIDER', value: 'twilio' }];
    if (sid)   secrets.push({ name: 'TWILIO_ACCOUNT_SID', value: sid });
    if (token) secrets.push({ name: 'TWILIO_AUTH_TOKEN',  value: token });
    if (from)  secrets.push({ name: 'SMS_FROM', value: from });
    if (msvc)  secrets.push({ name: 'TWILIO_MESSAGING_SERVICE_SID', value: msvc });
    setMsg('cn-sms-msg', 'Applying to project...', 'ok');
    try {
      var r = await afetch(PBASE + '/functions/v1/set-nation-secret', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, secrets: secrets })
      });
      var d = await r.json().catch(function(){ return {}; });
      if (!r.ok){ setMsg('cn-sms-msg', (d && d.error) ? ('Failed: ' + d.error + (d.name ? ' (' + d.name + ')' : '') + (d.detail ? ' - ' + String(d.detail).slice(0,160) : '')) : ('Failed: HTTP ' + r.status)); return; }
      var tEl = document.getElementById('cn-sms-token'); if (tEl) tEl.value = '';
      setMsg('cn-sms-msg', 'Applied to the project: ' + (d.applied || []).join(', ') + '. send-sms picks this up within about a minute.', 'ok');
      renderNationSmsStatus(sub, 'set');   // refresh the status line (truthy url flag)
      await audit('nation_sms_secrets_set', sub, (d.applied || []).join(', '));
    } catch (e){ setMsg('cn-sms-msg', 'Network error: ' + String(e).slice(0, 120)); }
  };

  // Render the single ON/OFF toggle per optional module. ON = the module is
  // licensed AND enabled for this nation; OFF = disabled (licensing is kept).
  // Loaded async: reads enabled state via set-nation-module; a module is ON when
  // it is both licensed (modules_licensed, absent = default licensed) and enabled
  // (saved value, else code default). _cnLicensedState mirrors the registry's
  // modules_licensed so the toggle can relicense live without a full form save.
  var _cnLicensedState = {};
  window.renderNationModuleEnablement = async function(sub, nationId, supabaseUrl, licensed){
    var body = document.getElementById('cn-modules-body');
    if(!body) return;
    _cnLicensedState = Object.assign({}, licensed || {});
    if(!supabaseUrl){
      body.innerHTML = '<div class="empty">This nation has no Supabase project yet, so modules cannot be turned on. Provision it first.</div>';
      return;
    }
    var enabled = {};
    try {
      var r = await afetch(PBASE + '/functions/v1/set-nation-module', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, action: 'get' })
      });
      var d = await r.json().catch(function(){ return {}; });
      if(!r.ok){ body.innerHTML = '<div class="empty">Could not load module state: ' + esc(d.error || ('HTTP ' + r.status)) + (d.detail ? ' - ' + esc(String(d.detail).slice(0,160)) : '') + '</div>'; return; }
      enabled = (d && d.enabled) || {};
    } catch(e){ body.innerHTML = '<div class="empty">Network error loading module state.</div>'; return; }
    var html = MODULES.map(function(m){
      var key = m[0];
      var isLicensed = (key in _cnLicensedState) ? !!_cnLicensedState[key] : true;
      var isEnabled  = (key in enabled) ? !!enabled[key] : (MODULE_DEFAULT_ENABLED[key] !== false);
      var isOn = isLicensed && isEnabled;
      return '<label style="display:inline-flex;align-items:center;gap:8px;font-weight:600;margin:0 16px 10px 0;font-size:13px;">'
        + '<input type="checkbox" class="cn-mod-toggle" data-module="' + esc(key) + '"' + (isOn ? ' checked' : '') + ' style="width:auto;"/> '
        + esc(m[1]) + '</label>';
    }).join('');
    body.innerHTML = html;
    Array.prototype.forEach.call(body.querySelectorAll('.cn-mod-toggle'), function(cb){
      cb.addEventListener('change', function(){ window.toggleNationModule(sub, nationId, cb.getAttribute('data-module'), cb.checked, cb); });
    });
  };

  // AI usage limit (Config card): reads/writes the nation's housing_settings
  // key 'ai_fair_use' via set-nation-module's get_ai_limit / set_ai_limit
  // actions. Blank = platform default (3,000,000/mo); 0 = no cap (unlimited).
  window.renderNationAiLimit = async function(sub, supabaseUrl){
    var body = document.getElementById('cn-ai-limit-body');
    if(!body) return;
    if(!supabaseUrl){ body.innerHTML = '<div class="empty">This nation has no Supabase project yet. Provision it first.</div>'; return; }
    var cfg = {};
    try {
      var r = await afetch(PBASE + '/functions/v1/set-nation-module', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, action: 'get_ai_limit' })
      });
      var d = await r.json().catch(function(){ return {}; });
      if(!r.ok){ body.innerHTML = '<div class="empty">Could not load the limit: ' + esc(d.error || ('HTTP ' + r.status)) + (d.detail ? ' - ' + esc(String(d.detail).slice(0,160)) : '') + '</div>'; return; }
      cfg = (d && d.ai_fair_use) || {};
    } catch(e){ body.innerHTML = '<div class="empty">Network error loading the limit.</div>'; return; }
    var raw = (cfg && cfg.monthly_tokens != null) ? cfg.monthly_tokens : '';
    var cur = (raw === '' || raw == null) ? '' : String(raw);
    var state = (cur === '') ? 'platform default (3,000,000/mo)' : (Number(cur) === 0 ? 'no cap (unlimited)' : Number(cur).toLocaleString('en-CA') + ' tokens/mo');
    body.innerHTML =
        '<div style="font-size:12px;margin-bottom:8px;">Current: <b>' + esc(state) + '</b></div>'
      + '<label>Monthly token cap</label><input id="cn-ai-limit" type="text" inputmode="numeric" placeholder="3,000,000 (default)" value="' + esc(cur) + '"/>';
  };

  window.saveNationAiLimit = async function(sub){
    var txt = String(((document.getElementById('cn-ai-limit') || {}).value) || '').trim();
    var val;
    if (txt === '') val = '';
    else {
      var n = parseInt(txt.replace(/[^0-9]/g, ''), 10);
      if (isNaN(n) || n < 0){ setMsg('cn-ai-limit-msg', 'Enter a whole number of tokens (0 = unlimited, blank = platform default).'); return; }
      val = n;
    }
    setMsg('cn-ai-limit-msg', 'Saving...', 'ok');
    try {
      var r = await afetch(PBASE + '/functions/v1/set-nation-module', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, action: 'set_ai_limit', monthly_tokens: val })
      });
      var d = await r.json().catch(function(){ return {}; });
      if(!r.ok){ setMsg('cn-ai-limit-msg', 'Failed: ' + (d.error || ('HTTP ' + r.status)) + (d.detail ? ' - ' + String(d.detail).slice(0,160) : '')); return; }
      var label = (val === '') ? 'platform default (3,000,000/mo)' : (val === 0 ? 'no cap (unlimited)' : val.toLocaleString('en-CA') + '/mo');
      setMsg('cn-ai-limit-msg', 'Saved: ' + label + '. Enforced on the nation\'s next AI request; its Settings card shows it read-only.', 'ok');
      await audit('nation_ai_limit_set', sub, label);
    } catch(e){ setMsg('cn-ai-limit-msg', 'Network error: ' + String(e).slice(0,120)); }
  };

  // ON  -> license (registry modules_licensed[key]=true) + enable (nation).
  // OFF -> disable (nation); licensing is intentionally left as-is.
  window.toggleNationModule = async function(sub, nationId, module, on, cb){
    setMsg('cn-mod-enable-msg', (on ? 'Turning on ' : 'Turning off ') + module + '...', 'ok');
    try {
      if(on){
        // 1) License it on the control-plane registry (merge into modules_licensed).
        _cnLicensedState[module] = true;
        var lr = await api('PATCH', '/nations?id=eq.' + encodeURIComponent(nationId), { modules_licensed: _cnLicensedState, updated_at: new Date().toISOString() }, 'return=minimal');
        if(!lr.ok){ if(cb) cb.checked = false; var lt = await lr.text().catch(function(){return '';}); setMsg('cn-mod-enable-msg', 'Could not license ' + module + ': ' + esc(String(lt).slice(0,160))); return; }
      }
      // 2) Enable/disable on the nation project.
      var r = await afetch(PBASE + '/functions/v1/set-nation-module', {
        method: 'POST',
        headers: { apikey: ANON, Authorization: 'Bearer ' + getAT(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ subdomain: sub, action: 'set', module: module, enabled: on })
      });
      var d = await r.json().catch(function(){ return {}; });
      if(!r.ok){
        if(cb) cb.checked = !on;   // revert on failure
        setMsg('cn-mod-enable-msg', 'Failed to ' + (on ? 'enable ' : 'disable ') + module + ': ' + (d.error || ('HTTP ' + r.status)) + (d.detail ? ' - ' + String(d.detail).slice(0,160) : ''));
        return;
      }
      setMsg('cn-mod-enable-msg', module + ' turned ' + (on ? 'on (licensed + enabled)' : 'off') + '. The nation app picks it up on its next page load.', 'ok');
      await audit('nation_module_' + (on ? 'on' : 'off'), sub, module);
    } catch(e){
      if(cb) cb.checked = !on;
      setMsg('cn-mod-enable-msg', 'Network error: ' + String(e).slice(0,120));
    }
  };

  window.addNationNote = async function(sub){
    var ta = document.getElementById('cn-note-body');
    var body = (ta && ta.value || '').trim();
    if (!body){ setMsg('cn-note-msg', 'Enter a note first.'); return; }
    var r = await api('POST', '/nation_notes', { subdomain: sub, body: body, author: jwtEmail() }, 'return=minimal');
    if (r.ok){ if (ta) ta.value = ''; setMsg('cn-note-msg', 'Note added.', 'ok'); await audit('nation_note_added', sub, ''); renderNationNotes(sub); }
    else { setMsg('cn-note-msg', 'Could not save the note.'); }
  };

  // ---- Invoices --------------------------------------------------------------
  var INV_STATUS = { draft: ['Draft', 'provisioning'], sent: ['Sent', 'provisioning'], partial: ['Partially paid', 'provisioning'], paid: ['Paid', 'active'], void: ['Void', 'suspended'], carried: ['Carried forward', 'active'] };
  // Outstanding balance on an invoice = total minus what's been received.
  function _invBalance(x){ return Math.round(((Number(x.total) || 0) - (Number(x.amount_paid) || 0)) * 100) / 100; }
  // Statuses that still owe money (feed the Outstanding KPI, the overdue flag,
  // and carry-forward). A 'draft' is NOT owed — it was never issued to the
  // nation, so counting it billed them for an unsent/abandoned draft (and flagged
  // past-due drafts as overdue). Only 'sent'/'partial' are real receivables.
  function _invOwing(x){ return (x.status === 'sent' || x.status === 'partial') && _invBalance(x) > 0.005; }
  window.invAddLine = function(prefill){
    var host = document.getElementById('cn-inv-lines'); if (!host) return;
    prefill = prefill || {};
    var desc  = esc(prefill.d || '');
    var qty   = (prefill.q != null ? prefill.q : 1);
    var price = (prefill.p != null && prefill.p !== '' ? prefill.p : '');
    var row = document.createElement('div');
    row.className = 'inv-line';
    row.style.cssText = 'display:grid;grid-template-columns:1fr 64px 88px 30px;gap:6px;margin-bottom:6px;align-items:center;';
    row.innerHTML =
        '<input class="inv-desc" placeholder="Description" value="' + desc + '" style="font-size:14px;padding:8px 10px;"/>'
      + '<input class="inv-qty" type="number" step="0.01" value="' + qty + '" title="Quantity" style="font-size:14px;padding:8px 10px;"/>'
      + '<input class="inv-price" type="number" step="0.01" value="' + price + '" placeholder="Unit $" title="Unit price" style="font-size:14px;padding:8px 10px;"/>'
      + '<button class="btn sm danger" type="button" data-act="inv-del-line" title="Remove line" style="padding:6px 0;">&times;</button>';
    // Carry the project label (if any) so _collectInvLines can group the PDF by it.
    if (prefill.project) row.dataset.project = prefill.project;
    host.appendChild(row);
  };
  // Add the selected fee-schedule item as a prefilled invoice line.
  window.invAddCatalogLine = function(){
    var sel = document.getElementById('cn-inv-catalog'); if (!sel) return;
    var it = FEE_SCHEDULE[parseInt(sel.value, 10)]; if (!it) return;
    window.invAddLine({ d: it.d, q: (it.q != null ? it.q : 1), p: it.custom ? '' : it.p });
  };
  // Add a consulting/travel line from the structured "professional services"
  // builder. The RATE comes from the contract fee schedule (feePrice, by exact
  // description); the composed description carries the project number + hours so
  // it prints on the invoice PDF. Travel time enforces the 8-hrs/travel-day
  // policy cap (NJC Travel Directive). Travel expenses bill at the entered
  // at-cost amount (no markup). These are NOT subscription lines, so they never
  // earn reseller commission.
  // Add a flat-plan subscription (and optional setup) line from the quick-add.
  // Prices from FLAT_PLAN (flatSubMonthly/flatSubAnnual/flatSetup) so a manual
  // invoice matches the dynamic path + the contract; the "subscription" wording
  // keeps it counted by the reseller commission (isRecurringLine). For recurring
  // billing use the Dynamic pricing toggle instead (reported home count).
  window.invAddSubLine = function(){
    var hint = document.getElementById('cn-sub-hint');
    function warn(m){ if (hint){ hint.textContent = m; hint.style.color = '#c23b4b'; } }
    function val(id){ var e = document.getElementById(id); return e ? e.value : ''; }
    var homes = parseInt(val('cn-sub-homes') || '', 10);
    if (!isFinite(homes) || homes < 0){ warn('Enter the number of homes.'); return; }
    var monthly = (val('cn-sub-cadence') || 'monthly') !== 'annual';
    var amt = monthly ? flatSubMonthly(homes) : flatSubAnnual(homes);
    window.invAddLine({ d: 'Nation Pathways subscription - flat plan (' + homes + ' home' + (homes === 1 ? '' : 's') + ', ' + (monthly ? 'monthly' : 'annual') + ')', q: 1, p: amt });
    var addSetup = !!((document.getElementById('cn-sub-setup') || {}).checked);
    if (addSetup){
      window.invAddLine({ d: 'One-time setup - flat (' + feeFmt(FLAT_PLAN.setupBase) + ' base + ' + feeFmt(FLAT_PLAN.setupPerHome) + '/home x ' + homes + ')', q: 1, p: flatSetup(homes) });
    }
    if (hint){ hint.style.color = ''; hint.textContent = 'Added below (' + feeFmt(amt) + (monthly ? '/mo' : '/yr') + (addSetup ? ' + setup ' + feeFmt(flatSetup(homes)) : '') + '). Adjust Qty / Unit if needed, then Create invoice & PDF.'; }
    var h = document.getElementById('cn-sub-homes'); if (h) h.value = '';
    var s = document.getElementById('cn-sub-setup'); if (s) s.checked = false;
  };
  // ---- Per-nation projects + daily time/activity log -------------------------
  function _projNumbers(p){ var b = []; if (p.number) b.push('#' + p.number); if (p.po_number) b.push('PO ' + p.po_number); return b.join(' / '); }
  function _projLabel(p){ var n = _projNumbers(p); return n ? (n + (p.name ? ' - ' + p.name : '')) : (p.name || 'Project'); }
  function _projById(id){ return (window._nicProjects || []).filter(function(p){ return String(p.id) === String(id); })[0] || null; }

  async function renderNationProjects(sub){
    var host = document.getElementById('cn-projects'); if (!host) return;
    var r = await api('GET', '/nation_projects?subdomain=eq.' + encodeURIComponent(sub) + '&order=created_at.desc');
    var rows = r.ok ? await r.json().catch(function(){ return []; }) : [];
    window._nicProjects = rows;
    var list = !rows.length ? '<div class="empty">No projects yet.</div>'
      : '<div class="std-table-card"><div class="std-scroll"><table class="std-table"><thead><tr><th>Project</th><th>Numbers</th><th>Status</th><th></th></tr></thead><tbody>'
        + rows.map(function(p){
            return '<tr>'
              + '<td><div class="std-id-main">' + esc(p.name || '(unnamed)') + '</div></td>'
              + '<td>' + esc(_projNumbers(p) || '—') + '</td>'
              + '<td><span class="pill ' + (p.status === 'closed' ? 'suspended' : 'active') + '">' + (p.status === 'closed' ? 'Closed' : 'Active') + '</span></td>'
              + '<td class="std-rowend"><div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap;">'
              +   '<button class="btn sm ghost" type="button" data-act="proj-status" data-id="' + esc(p.id) + '" data-status="' + (p.status === 'closed' ? 'active' : 'closed') + '" data-sub="' + esc(sub) + '">' + (p.status === 'closed' ? 'Reopen' : 'Close') + '</button>'
              +   '<button class="btn sm danger" type="button" data-act="proj-del" data-id="' + esc(p.id) + '" data-sub="' + esc(sub) + '">Delete</button>'
              + '</div></td></tr>';
          }).join('') + '</tbody></table></div></div>';
    host.innerHTML = list
      + '<div style="display:grid;grid-template-columns:150px 150px 1fr auto;gap:8px;align-items:end;margin-top:12px;">'
      +   '<div><label>Project #</label><input id="cn-proj-number" placeholder="e.g. NP-2026-01"/></div>'
      +   '<div><label>PO #</label><input id="cn-proj-po" placeholder="optional"/></div>'
      +   '<div><label>Name</label><input id="cn-proj-name" placeholder="e.g. Economic development plan"/></div>'
      +   '<button class="btn sm" type="button" data-act="proj-add" data-sub="' + esc(sub) + '">+ Add project</button>'
      + '</div><div class="msg" id="cn-proj-msg"></div>';
    // Re-render the time log now that projects are loaded (dropdown + labels).
    if (document.getElementById('cn-time')) renderNationTime(sub);
  }
  function _timeProjOptions(){
    return '<option value="">— no project —</option>' + (window._nicProjects || []).filter(function(p){ return p.status !== 'closed'; })
      .map(function(p){ return '<option value="' + esc(p.id) + '">' + esc(_projLabel(p)) + '</option>'; }).join('');
  }
  window.addNationProject = async function(sub){
    function v(id){ var e = document.getElementById(id); return e ? e.value.trim() : ''; }
    var number = v('cn-proj-number'), po = v('cn-proj-po'), name = v('cn-proj-name');
    if (!number && !po && !name){ setMsg('cn-proj-msg', 'Enter a project number, PO number or name.'); return; }
    var r = await api('POST', '/nation_projects', { subdomain: sub, number: number || null, po_number: po || null, name: name || null, created_by: jwtEmail() }, 'return=minimal');
    if (r.ok){ await audit('nation_project_added', sub, (number || po || name)); renderNationProjects(sub); }
    else setMsg('cn-proj-msg', 'Could not add the project.');
  };
  window.setProjectStatus = async function(id, status, sub){
    var r = await api('PATCH', '/nation_projects?id=eq.' + encodeURIComponent(id), { status: status }, 'return=minimal');
    if (r.ok){ renderNationProjects(sub); }
  };
  window.deleteNationProject = async function(id, sub){
    if (!(await dlgConfirm('Delete this project? Time entries keep their work but lose the project link.', { title: 'Delete project', okText: 'Delete' }))) return;
    var r = await api('DELETE', '/nation_projects?id=eq.' + encodeURIComponent(id), null, 'return=minimal');
    if (r.ok){ renderNationProjects(sub); }   // chains renderNationTime
  };

  // Swap the entry fields + rate hint when the branching category changes, and
  // show the live auto-calculated amount. Travel mileage/meals and hourly work
  // all bill from the contract rate schedule, so their Amount is computed (read-
  // only) from the quantity x rate; only at-cost/fixed take a typed amount.
  window._svcTreeOnChange = function(mount){
    if (!mount || mount.id !== 'cn-time-cat') return;
    var res = _svcTreeResolve(mount);
    var hintEl    = document.getElementById('cn-time-hint');
    var jurisWrap = document.getElementById('cn-time-juriswrap');
    var timeWrap  = document.getElementById('cn-time-timewrap');
    var qtyWrap   = document.getElementById('cn-time-qtywrap');
    var qtyLabel  = document.getElementById('cn-time-qtylabel');
    var qtyInput  = document.getElementById('cn-time-qty');
    var kind = res ? res.kind : null;
    var isMileage = (kind === 'mileage'), isMeal = (kind === 'meal_per_diem');
    var isQty = isMileage || isMeal;
    if (jurisWrap) jurisWrap.style.display = isMileage ? '' : 'none';
    if (timeWrap)  timeWrap.style.display  = isQty ? 'none' : '';
    if (qtyWrap)   qtyWrap.style.display   = isQty ? '' : 'none';
    if (qtyLabel)  qtyLabel.textContent    = isMileage ? 'Kilometres' : (isMeal ? 'Days' : 'Quantity');
    if (qtyInput && isQty){ qtyInput.step = isMeal ? '1' : '1'; qtyInput.placeholder = isMileage ? 'km' : 'days'; }
    // Meals: show the per-meal claim checkboxes (some meals may be provided).
    var mealsWrap = document.getElementById('cn-time-mealswrap');
    if (mealsWrap){
      if (isMeal){
        // Build once per switch into meals; preserve ticks if already shown.
        var prev = mealsWrap.querySelector('[data-meal-claim]') ? _mealSelectedKeys() : null;
        mealsWrap.innerHTML = _mealChoicesHtml(prev);
        mealsWrap.style.display = '';
        Array.prototype.forEach.call(mealsWrap.querySelectorAll('[data-meal-claim]'), function(b){ b.addEventListener('change', _timeRecalc); });
      } else { mealsWrap.style.display = 'none'; mealsWrap.innerHTML = ''; }
    }
    if (hintEl){
      if (!res) hintEl.textContent = '';
      else if (kind === 'atcost') hintEl.textContent = 'At cost — enter the amount (no markup). Use the Amount field.';
      else if (kind === 'fixed')  hintEl.textContent = 'Fixed price — enter the amount; a description is required. Use the Amount field.';
      else if (isMileage) hintEl.textContent = 'Mileage billed from the NJC Travel Directive — pick the province/territory and enter kilometres; the amount is calculated automatically.';
      else if (isMeal)    hintEl.textContent = 'Meal per-diem (NJC Travel Directive) — enter the number of days and tick the meals claimed; the amount is calculated automatically.';
      else hintEl.textContent = feeFmt(feePrice(res.feeDesc)) + '/hr — use the Time field (hours + minutes)' + (kind === 'travel_time' ? ', travel time capped at 8 hrs/day' : '') + (res.needsDesc ? '; a description is required' : '') + '.';
    }
    // Refresh the jurisdiction option labels (rates may have loaded after render).
    if (isMileage){ var js = document.getElementById('cn-time-juris'); if (js){ var cur = js.value; js.innerHTML = _njcJurisOptions(cur || 'Ontario'); } }
    _timeRecalc();
  };
  // Compute and display the auto-calculated amount for rate-driven activities
  // (hourly / travel time / mileage / meals). At-cost and fixed keep a typed,
  // editable amount. Returns the computed {qty, rate, amount} or null.
  function _timeRecalc(){
    var amtEl = document.getElementById('cn-time-amt');
    var mount = document.getElementById('cn-time-cat');
    var res = mount ? _svcTreeResolve(mount) : null;
    if (!amtEl) return null;
    if (!res || res.kind === 'atcost' || res.kind === 'fixed'){
      amtEl.readOnly = false; amtEl.style.background = '';
      return null;
    }
    function nval(id){ var e = document.getElementById(id); return e ? (parseFloat(e.value) || 0) : 0; }
    var qty = 0, rate = 0;
    if (res.kind === 'mileage'){
      var juris = (document.getElementById('cn-time-juris') || {}).value || 'Ontario';
      qty = Math.max(0, nval('cn-time-qty')); rate = _njcKmDollars(juris);
    } else if (res.kind === 'meal_per_diem'){
      qty = Math.max(0, nval('cn-time-qty')); rate = _mealRateFor(_mealSelectedKeys());
    } else { // hourly / travel_time
      var wholeH = Math.max(0, Math.floor(nval('cn-time-hrs')));
      var mins   = parseInt((document.getElementById('cn-time-min') || {}).value || '0', 10) || 0;
      qty = wholeH + mins / 60; rate = feePrice(res.feeDesc);
    }
    var amount = Math.round(qty * rate * 100) / 100;
    amtEl.readOnly = true; amtEl.style.background = 'var(--bg, #f6f6f4)';
    amtEl.value = amount > 0 ? amount.toFixed(2) : '';
    return { qty: qty, rate: rate, amount: amount, kind: res.kind };
  }
  window._timeRecalc = _timeRecalc;
  // Time-entry display helpers (unit-aware for travel mileage/meals).
  function _timeIsHourly(e){ return e && (e.kind === 'hourly' || e.kind === 'travel_time' || !e.kind); }
  function _timeAmount(e){
    if (!e) return 0;
    if (_timeIsHourly(e)) return (Number(e.hours) || 0) * (Number(e.rate) || 0);
    return Number(e.amount) || 0;   // atcost / fixed / mileage / meal_per_diem carry a stored amount
  }
  function _timeQtyCell(e){
    if (!e) return '—';
    if (e.kind === 'mileage')       return (Number(e.hours) || 0) + ' km';
    if (e.kind === 'meal_per_diem'){ var d = Number(e.hours) || 0; return d + ' day' + (d === 1 ? '' : 's'); }
    if (e.kind === 'atcost' || e.kind === 'fixed') return '—';
    return _fmtHoursMin(e.hours);
  }
  async function renderNationTime(sub){
    var host = document.getElementById('cn-time'); if (!host) return;
    await _njcEnsureLoaded();   // travel rate schedule (mileage/meal auto-calc + jurisdiction list)
    var r = await api('GET', '/nation_time_entries?subdomain=eq.' + encodeURIComponent(sub) + '&billed=eq.false&order=entry_date.desc,created_at.desc');
    var rows = r.ok ? await r.json().catch(function(){ return []; }) : [];
    window._nicTime = rows; window._nicTimeSub = sub;
    var totHours = 0, totAmt = 0;
    rows.forEach(function(e){
      if (_timeIsHourly(e)) totHours += Number(e.hours) || 0;   // real time only (km/days are not hours)
      totAmt += _timeAmount(e);
    });
    totAmt = Math.round(totAmt * 100) / 100; totHours = Math.round(totHours * 100) / 100;
    var list = !rows.length ? '<div class="empty">No unbilled time yet.</div>'
      : '<div class="std-table-card"><div class="std-scroll"><table class="std-table"><thead><tr><th>Date</th><th>Activity</th><th>Project</th><th>Qty</th><th>Amount</th><th></th></tr></thead><tbody>'
        + rows.map(function(e){
            var cat = (e.category_path && e.category_path.length) ? e.category_path.join(' / ') : (e.category_key || '—');
            var proj = _projById(e.project_id);
            var amt = _timeAmount(e);
            var _prov = (e.data && e.data.jurisdiction) ? e.data.jurisdiction
                      : (e.kind === 'meal_per_diem' && e.data && Array.isArray(e.data.meals) && e.data.meals.length && e.data.meals.length < 4) ? ('meals: ' + e.data.meals.map(_mealLabel).join(', '))
                      : '';
            var sub2 = _prov ? (_prov + ((e.description) ? ' — ' + e.description : '')) : (e.description || '');
            return '<tr>'
              + '<td>' + esc(e.entry_date || '') + '</td>'
              + '<td><div class="std-id-main">' + esc(cat) + '</div>' + (sub2 ? '<div class="std-id-sub">' + esc(sub2) + '</div>' : '') + '</td>'
              + '<td>' + esc(proj ? _projLabel(proj) : '—') + '</td>'
              + '<td>' + esc(_timeQtyCell(e)) + '</td>'
              + '<td class="num">' + _money(amt) + '</td>'
              + '<td class="std-rowend"><button class="btn sm danger" type="button" data-act="time-del" data-id="' + esc(e.id) + '" data-sub="' + esc(sub) + '" title="Delete">&times;</button></td></tr>';
          }).join('') + '</tbody></table></div></div>';
    host.innerHTML =
        '<div style="display:grid;grid-template-columns:140px 1fr;gap:8px;align-items:start;">'
      +   '<div><label>Date</label><input id="cn-time-date" type="date" value="' + _dPlus(0) + '"/></div>'
      +   '<div><label>Category</label><div id="cn-time-cat" class="svc-branch"></div></div>'
      + '</div>'
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;align-items:end;margin-top:6px;">'
      +   '<div><label>Project</label><select id="cn-time-proj">' + _timeProjOptions() + '</select></div>'
      +   '<div id="cn-time-juriswrap" style="display:none;"><label>Province / territory</label><select id="cn-time-juris">' + _njcJurisOptions() + '</select></div>'
      + '</div>'
      + '<div style="display:grid;grid-template-columns:1fr 160px;gap:8px;align-items:end;margin-top:6px;">'
      +   '<div>'
      +     '<div id="cn-time-timewrap"><label>Time (h : m)</label><div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">'
      +         '<input id="cn-time-hrs" type="number" step="1" min="0" placeholder="h" title="Whole hours"/>'
      +         '<select id="cn-time-min" title="Minutes (10-minute increments, per the fee schedule)">' + _TIME_MIN_OPTIONS + '</select>'
      +       '</div></div>'
      +     '<div id="cn-time-qtywrap" style="display:none;"><label id="cn-time-qtylabel">Quantity</label><input id="cn-time-qty" type="number" step="1" min="0" placeholder="0"/></div>'
      +   '</div>'
      +   '<div><label>Amount $</label><input id="cn-time-amt" type="number" step="0.01" min="0" placeholder="travel exp / fixed"/></div>'
      + '</div>'
      + '<div id="cn-time-mealswrap" style="display:none;margin-top:8px;"></div>'
      + '<label>Description</label><input id="cn-time-desc" placeholder="What was done"/>'
      + '<div id="cn-time-hint" class="sub" style="font-size:11px;margin:6px 0;"></div>'
      + '<button class="btn sm" type="button" data-act="time-add" data-sub="' + esc(sub) + '">+ Add time entry</button>'
      + '<div class="msg" id="cn-time-msg"></div>'
      + '<div style="margin-top:14px;display:flex;align-items:center;gap:12px;flex-wrap:wrap;">'
      +   '<div style="font-weight:700;font-size:13px;">Unbilled &mdash; ' + rows.length + ' entr' + (rows.length === 1 ? 'y' : 'ies') + (totHours ? ' &middot; ' + _fmtHoursMin(totHours) : '') + ' &middot; ' + _money(totAmt) + '</div>'
      +   (rows.length ? '<button class="btn sm" type="button" data-act="time-to-inv" data-sub="' + esc(sub) + '">Add to a new invoice &rarr;</button>' : '')
      + '</div>'
      + '<div style="margin-top:6px;">' + list + '</div>';
    _svcTreeRender(document.getElementById('cn-time-cat'));
    // Live-recalculate the auto-amount as the quantity / jurisdiction / time changes.
    ['cn-time-hrs','cn-time-min','cn-time-qty','cn-time-juris'].forEach(function(id){
      var el = document.getElementById(id);
      if (el){ el.addEventListener('input', _timeRecalc); el.addEventListener('change', _timeRecalc); }
    });
    var banner = document.getElementById('cn-inv-time');
    if (banner){
      if (rows.length){
        banner.style.display = '';
        banner.innerHTML = '<div style="font-size:12px;color:var(--ink);">Unbilled time: <b>' + _money(totAmt) + '</b> across ' + rows.length + ' entr' + (rows.length === 1 ? 'y' : 'ies') + '.</div>'
          + '<button class="btn sm ghost" type="button" data-act="time-to-inv" data-sub="' + esc(sub) + '" style="margin:6px 0 0;">+ Add unbilled time to this invoice</button>';
      } else { banner.style.display = 'none'; banner.innerHTML = ''; }
    }
  }
  window.addTimeEntry = async function(sub){
    function v(id){ var e = document.getElementById(id); return e ? e.value : ''; }
    function warn(m){ setMsg('cn-time-msg', m); }
    var res = _svcTreeResolve(document.getElementById('cn-time-cat'));
    if (!res){ warn('Pick a category all the way to a specific activity.'); return; }
    var date = v('cn-time-date') || _dPlus(0);
    var desc = String(v('cn-time-desc') || '').trim();
    if (res.needsDesc && !desc){ warn('A description is required for this activity.'); return; }
    var row = { subdomain: sub, project_id: (v('cn-time-proj') || null), entry_date: date, category_path: res.path, category_key: res.key || null, kind: res.kind, description: desc || null, created_by: jwtEmail() };
    if (res.kind === 'mileage'){
      // Mileage: amount = kilometres x the jurisdiction's NJC kilometric rate.
      var juris = v('cn-time-juris') || 'Ontario';
      var km = Math.max(0, parseFloat(v('cn-time-qty') || '0') || 0);
      if (!(km > 0)){ warn('Enter the kilometres driven.'); return; }
      var kmRate = _njcKmDollars(juris);
      row.hours = km;                                   // quantity (km) rides the hours column
      row.rate = kmRate;                                // $ per km
      row.amount = Math.round(km * kmRate * 100) / 100; // stored for an exact, locked line
      row.data = { unit: 'km', jurisdiction: juris, cents_per_km: _njcKmCents(juris) };
    } else if (res.kind === 'meal_per_diem'){
      // Meals: amount = days x the rate of the meals CLAIMED (some may be
      // provided, so only the ticked meals count).
      var days = Math.max(0, parseFloat(v('cn-time-qty') || '0') || 0);
      if (!(days > 0)){ warn('Enter the number of days.'); return; }
      var mealKeys = _mealSelectedKeys();
      if (!mealKeys.length){ warn('Tick at least one meal to claim.'); return; }
      var dayRate = _mealRateFor(mealKeys);
      row.hours = days;                                 // quantity (days) rides the hours column
      row.rate = dayRate;                               // $ per day for the claimed meals
      row.amount = Math.round(days * dayRate * 100) / 100;
      row.data = { unit: 'day', meals: mealKeys };
    } else if (res.kind === 'atcost' || res.kind === 'fixed'){
      var amt = parseFloat(v('cn-time-amt') || '0') || 0;
      if (!(amt > 0)){ warn('Enter the amount.'); return; }
      row.amount = Math.round(amt * 100) / 100;
    } else {
      // Time is entered as whole hours + minutes (10-min increments), per the
      // fee schedule — never a raw decimal — so the billed quantity lands exactly
      // on the grid (e.g. 1 h 10 min = 7/6 h), with hours x rate kept precise.
      var wholeH = Math.max(0, Math.floor(parseFloat(v('cn-time-hrs') || '0') || 0));
      var mins   = parseInt(v('cn-time-min') || '0', 10) || 0;
      var hrs    = wholeH + mins / 60;
      if (!(hrs > 0)){ warn('Enter the time (hours and/or minutes).'); return; }
      if (res.kind === 'travel_time' && hrs > 8){ warn('Travel time is capped at 8 hrs per travel day — log multi-day travel as separate dated entries.'); return; }
      row.hours = hrs; row.rate = feePrice(res.feeDesc);
    }
    var r = await api('POST', '/nation_time_entries', row, 'return=minimal');
    // Resilience: the `data` jsonb column is added by re-running
    // nation_projects_time.sql. If it isn't there yet, retry without it and fold
    // the mileage jurisdiction into the description so the entry still saves.
    if (!r.ok && row.data){
      var jur = row.data.jurisdiction;
      delete row.data;
      if (jur && !row.description) row.description = jur;
      r = await api('POST', '/nation_time_entries', row, 'return=minimal');
    }
    if (r.ok){ await audit('nation_time_added', sub, res.fullLabel + ' ' + date); renderNationTime(sub); }
    else warn('Could not save the time entry.');
  };
  window.deleteTimeEntry = async function(id, sub){
    var r = await api('DELETE', '/nation_time_entries?id=eq.' + encodeURIComponent(id), null, 'return=minimal');
    if (r.ok){ renderNationTime(sub); }
  };
  // Compose an invoice line from a time entry.
  function _timeEntryLine(e){
    var cat = (e.category_path && e.category_path.length) ? e.category_path[e.category_path.length - 1] : (e.category_key || 'Service');
    // projTxt = short numbers for the description tail; pLbl = full "#num - name"
    // label carried on the line so the invoice PDF can group + subtotal by project.
    var proj = _projById(e.project_id), projTxt = proj ? _projNumbers(proj) : '', pLbl = proj ? _projLabel(proj) : '';
    var tail = (projTxt ? ' — ' + projTxt : '') + (e.description ? ' — ' + e.description : '');
    if (e.kind === 'mileage'){
      var jur = (e.data && e.data.jurisdiction) ? e.data.jurisdiction + ' — ' : '';
      var km = Number(e.hours) || 0;
      return { d: cat + tail + ' (' + jur + km + ' km @ ' + feeFmt(Number(e.rate) || 0) + '/km, NJC Travel Directive' + (e.entry_date ? ', ' + e.entry_date : '') + ')', q: km, p: Number(e.rate) || 0, project: pLbl };
    }
    if (e.kind === 'meal_per_diem'){
      var dys = Number(e.hours) || 0;
      var mealTxt = (e.data && Array.isArray(e.data.meals) && e.data.meals.length && e.data.meals.length < 4)
        ? ' (' + e.data.meals.map(_mealLabel).join(', ') + ')' : '';
      return { d: cat + tail + ' (' + dys + ' day' + (dys === 1 ? '' : 's') + mealTxt + ' @ ' + feeFmt(Number(e.rate) || 0) + '/day per-diem, NJC Travel Directive' + (e.entry_date ? ', ' + e.entry_date : '') + ')', q: dys, p: Number(e.rate) || 0, project: pLbl };
    }
    if (e.kind === 'atcost' || e.kind === 'fixed'){
      return { d: cat + tail + (e.entry_date ? ' (' + e.entry_date + ')' : ''), q: 1, p: Math.round((Number(e.amount) || 0) * 100) / 100, project: pLbl };
    }
    return { d: cat + tail + ' (' + _fmtHoursMin(e.hours) + ' @ ' + feeFmt(Number(e.rate) || 0) + '/hr' + (e.entry_date ? ', ' + e.entry_date : '') + ')', q: Number(e.hours) || 0, p: Number(e.rate) || 0, project: pLbl };
  }
  window.addUnbilledTimeToInvoice = function(sub){
    var rows = window._nicTime || [];
    if (!rows.length){ dlgAlert('No unbilled time to add.'); return; }
    // Idempotent: only add entries not already queued, so clicking the button on
    // the Time tab and again on the Invoices banner doesn't duplicate lines.
    var pending = window._pendingTimeEntryIds || [];
    var fresh = rows.filter(function(e){ return pending.indexOf(e.id) === -1; });
    fresh.forEach(function(e){ window.invAddLine(_timeEntryLine(e)); });
    window._pendingTimeEntryIds = pending.concat(fresh.map(function(e){ return e.id; }));
    // Switch to the Invoices tab and open the New-invoice builder so the result
    // is visible (the entry point also lives on the Time tab's Unbilled summary).
    if (typeof window.finTab === 'function') window.finTab('invoices');
    var det = document.querySelector('details.fin-create'); if (det){ det.open = true; try { det.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch(e){} }
    var n = fresh.length || rows.length;
    adminToast(n + ' time entr' + (n === 1 ? 'y' : 'ies') + ' added to the invoice — marked billed when you Create it.');
  };
  // Mark pending time entries billed after an invoice is created from them.
  async function _markTimeEntriesBilled(number){
    var ids = window._pendingTimeEntryIds || [];
    if (!ids.length) return;
    window._pendingTimeEntryIds = null;
    for (var i = 0; i < ids.length; i++){
      try { await api('PATCH', '/nation_time_entries?id=eq.' + encodeURIComponent(ids[i]), { billed: true, invoice_number: number, billed_at: new Date().toISOString() }, 'return=minimal'); } catch (e){}
    }
    if (window._nicTimeSub) renderNationTime(window._nicTimeSub);
  }
  // Discount helper: percent-of-base or fixed dollars, clamped to [0, base].
  // Returns the rounded dollar amount taken off. Used by manual invoices, the
  // interest recompute, and recurring-billing generation so the three paths
  // can never disagree on the math.
  function _calcDiscount(base, type, value){
    if ((type !== 'percent' && type !== 'fixed') || !(value > 0)) return 0;
    var d = (type === 'percent') ? base * value / 100 : value;
    return Math.round(Math.min(d, Math.max(base, 0)) * 100) / 100;
  }
  // Carried-forward lines are already-tax-inclusive prior balances: the
  // recurring-billing rule (recurring-invoices edge fn) never discounts or
  // re-taxes them, and the admin paths below must agree. Both writers stamp
  // this exact description prefix.
  function _isCarriedLine(l){ return /^Balance carried forward/i.test(String((l && l.description) || '')); }
  function _carriedSubtotal(lines){
    return Math.round((lines || []).filter(_isCarriedLine)
      .reduce(function(a, l){ return a + (Number(l.qty) || 0) * (Number(l.unit_price) || 0); }, 0) * 100) / 100;
  }
  function _collectInvLines(){
    var out = [];
    Array.prototype.forEach.call(document.querySelectorAll('#cn-inv-lines .inv-line'), function(row){
      var desc = (row.querySelector('.inv-desc') || {}).value || '';
      var qty  = parseFloat((row.querySelector('.inv-qty') || {}).value || '0') || 0;
      var price = parseFloat((row.querySelector('.inv-price') || {}).value || '0') || 0;
      var proj  = (row.dataset && row.dataset.project) || '';
      if (desc.trim() && (qty || price)) { var _o = { description: desc.trim(), qty: qty, unit_price: price }; if (proj) _o.project = proj; out.push(_o); }
    });
    return out;
  }
  async function nextInvoiceNumber(){
    var year = new Date().getFullYear();
    var r = await api('GET', '/nation_invoices?select=number');
    var rows = r.ok ? await r.json().catch(function(){ return []; }) : [];
    // Match any prefix for the current year (a legacy prefix or the current NP-)
    // so the sequence continues unbroken across a brand rename; issue new numbers
    // under the NP prefix.
    var re = new RegExp('-' + year + '-(\\d+)$'), max = 0;
    rows.forEach(function(x){ var m = re.exec(String(x.number || '')); if (m){ var nn = parseInt(m[1], 10); if (nn > max) max = nn; } });
    return 'NP-' + year + '-' + String(max + 1).padStart(2, '0');
  }
  // today's ISO (YYYY-MM-DD) for overdue comparison.
  function _finToday(){ return _dPlus(0); }
  // Classify one invoice for the list + KPIs: effective status, overdue flag,
  // balance, paid amount. "partial" = a sent invoice with some (not full) payment.
  function _invClass(x){
    var bal = _invBalance(x), paid = Number(x.amount_paid) || 0;
    var eff = (x.status === 'sent' && paid > 0.005 && bal > 0.005) ? 'partial' : x.status;
    var overdue = _invOwing(x) && !!x.due_date && String(x.due_date) < _finToday();
    return { eff: eff, overdue: overdue, bal: bal, paid: paid };
  }
  // Does an invoice match a status filter chip? "overdue" is a derived bucket.
  function _invMatch(x, f){
    if (f === 'all') return true;
    var c = _invClass(x);
    return (f === 'overdue') ? c.overdue : (c.eff === f);
  }
  // Set a Finance KPI tile's value + meta spans (ids: <id> and <id>-m).
  function _finKpi(id, v, m){
    var ve = document.getElementById(id); if (ve) ve.innerHTML = v;
    var me = document.getElementById(id + '-m'); if (me) me.innerHTML = (m == null || m === '') ? '&nbsp;' : m;
  }
  async function renderNationInvoices(sub){
    var host = document.getElementById('cn-invoices'); if (!host) return;
    var r = await api('GET', '/nation_invoices?subdomain=eq.' + encodeURIComponent(sub) + '&order=issue_date.desc');
    var inv = r.ok ? await r.json().catch(function(){ return []; }) : [];
    // Stash for on-demand PDF view + carry-forward + client-side chip filtering.
    // Clearing any pending carry-forward intent here means a re-render (nation
    // switch / tab reopen) can't leak it onto an unrelated invoice.
    window._nicInvoices = inv;
    window._nicCarryIds = null;
    window._pendingTimeEntryIds = null;   // reset the "mark billed" queue on nation switch / re-render
    window._nicInvSub = sub;
    if (window._nicInvFilter == null) window._nicInvFilter = 'all';
    _nicRenderInvTable();
    // Carry-forward banner in the New invoice area: total unpaid balance across
    // all owing invoices, one click to add it as a line on the next invoice.
    var cf = document.getElementById('cn-inv-carry');
    if (cf){
      var owing = inv.filter(_invOwing);
      var total = Math.round(owing.reduce(function(a, x){ return a + _invBalance(x); }, 0) * 100) / 100;
      if (owing.length){
        cf.style.display = '';
        cf.innerHTML = '<div style="font-size:12px;color:var(--ink);">Outstanding from ' + owing.length + ' invoice' + (owing.length > 1 ? 's' : '')
          + ': <b>' + _money(total) + '</b> (' + owing.map(function(x){ return esc(x.number); }).join(', ') + ')</div>'
          + '<button class="btn sm ghost" type="button" data-act="inv-carry" data-sub="' + esc(sub) + '" style="margin:6px 0 0;">+ Carry forward ' + _money(total) + ' onto this invoice</button>';
      } else { cf.style.display = 'none'; cf.innerHTML = ''; }
    }
  }
  // Render the invoice table + status chips + KPI tiles from the stashed invoices
  // (client-side; no refetch), filtered by window._nicInvFilter. Chips re-call this.
  function _nicRenderInvTable(){
    var host = document.getElementById('cn-invoices'); if (!host) return;
    var inv = window._nicInvoices || [];
    var sub = window._nicInvSub || '';
    var f = window._nicInvFilter || 'all';
    // KPIs
    var curYear = String(new Date().getFullYear());
    var outstanding = 0, overdueSum = 0, overdueCount = 0, owingCount = 0, paidYtd = 0;
    inv.forEach(function(x){
      var c = _invClass(x);
      if (_invOwing(x)){ outstanding += c.bal; owingCount++; }
      if (c.overdue){ overdueSum += c.bal; overdueCount++; }
      if (x.paid_date && String(x.paid_date).slice(0, 4) === curYear) paidYtd += (Number(x.amount_paid) || 0);
    });
    outstanding = Math.round(outstanding * 100) / 100; overdueSum = Math.round(overdueSum * 100) / 100; paidYtd = Math.round(paidYtd * 100) / 100;
    _finKpi('kpi-fin-out', _money(outstanding), owingCount ? (owingCount + ' open invoice' + (owingCount > 1 ? 's' : '')) : 'all settled');
    _finKpi('kpi-fin-paid', _money(paidYtd), curYear);
    _finKpi('kpi-fin-over', overdueCount ? '<span style="color:var(--danger);">' + overdueCount + '</span>' : '0', overdueCount ? _money(overdueSum) + ' past due' : 'none');
    // Status filter chips (only buckets that have rows, plus All)
    var BUCKETS = [['all', 'All'], ['draft', 'Draft'], ['sent', 'Sent'], ['partial', 'Partial'], ['overdue', 'Overdue'], ['paid', 'Paid'], ['void', 'Void'], ['carried', 'Carried']];
    var chips = document.getElementById('cn-inv-chips');
    if (chips){
      chips.innerHTML = BUCKETS.map(function(b){
        var key = b[0];
        var cnt = (key === 'all') ? inv.length : inv.filter(function(x){ return _invMatch(x, key); }).length;
        if (key !== 'all' && cnt === 0) return '';
        return '<button class="fin-chip' + (f === key ? ' on' : '') + '" type="button" data-act="inv-filter" data-status="' + key + '">' + b[1] + '<span class="c">' + cnt + '</span></button>';
      }).join('');
    }
    // Table (filtered). Sort open/actionable invoices (draft/sent/partial/overdue)
    // to the top and settled/closed ones (paid/void/carried) to the bottom; within
    // each group, newest issue date first -- so old, settled invoices sink lowest.
    var shown = inv.filter(function(x){ return _invMatch(x, f); }).sort(function(a, b){
      var ra = _invOwing(a) ? 0 : 1, rb = _invOwing(b) ? 0 : 1;
      if (ra !== rb) return ra - rb;
      var da = String(a.issue_date || ''), db = String(b.issue_date || '');
      return da < db ? 1 : (da > db ? -1 : 0);
    });
    if (!shown.length){ host.innerHTML = '<div class="empty">' + (inv.length ? 'No ' + (f === 'all' ? '' : f + ' ') + 'invoices.' : 'No invoices yet.') + '</div>'; return; }
    var rows = shown.map(function(x){
      var c = _invClass(x);
      var st = INV_STATUS[c.eff] || ['?', 'provisioning'];
      var acts = '';
      if (x.status === 'draft') acts += '<button class="btn sm ghost" type="button" data-act="inv-status" data-id="' + esc(x.id) + '" data-status="sent" data-sub="' + esc(sub) + '">Mark sent</button>';
      if (_invOwing(x)) acts += '<button class="btn sm ghost" type="button" data-act="inv-pay" data-id="' + esc(x.id) + '" data-sub="' + esc(sub) + '">Record payment</button>';
      if (x.status === 'sent' || x.status === 'partial' || x.status === 'paid') acts += '<button class="btn sm ghost" type="button" data-act="inv-interest" data-id="' + esc(x.id) + '" data-sub="' + esc(sub) + '" title="Add past-due interest (1%/month)">+ Interest</button>';
      if (x.status !== 'void' && x.status !== 'paid' && x.status !== 'carried') acts += '<button class="btn sm danger" type="button" data-act="inv-status" data-id="' + esc(x.id) + '" data-status="void" data-sub="' + esc(sub) + '">Void</button>';
      var meta = [];
      if (x.due_date)  meta.push('due ' + esc(x.due_date));
      if (Number(x.discount) > 0.005) meta.push('discount -' + _money(x.discount));
      if (c.paid > 0.005 && c.bal > 0.005) meta.push('paid ' + _money(c.paid) + ' of ' + _money(x.total));
      if (x.paid_date) meta.push((c.bal > 0.005 ? 'last pmt ' : 'paid ') + esc(x.paid_date));
      if (c.bal > 0.005 && (x.status === 'sent' || x.status === 'partial')) meta.push('<b style="color:var(--danger);">balance ' + _money(c.bal) + '</b>');
      return '<tr>'
        + '<td><div class="std-id"><div style="min-width:0;">'
        +   '<div class="std-id-main"><button class="btn sm ghost" type="button" data-act="inv-view" data-id="' + esc(x.id) + '" data-sub="' + esc(sub) + '" title="View invoice PDF" style="margin:0;padding:2px 6px;font-weight:700;text-decoration:underline;">' + esc(x.number) + '</button></div>'
        +   (x.issue_date ? '<div class="std-id-sub">issued ' + esc(x.issue_date) + '</div>' : '')
        + '</div></div></td>'
        + '<td class="num">' + _money(x.total, x.currency) + '</td>'
        + '<td><span class="pill ' + st[1] + '">' + st[0] + '</span>' + (c.overdue ? '<span class="inv-overdue">Overdue</span>' : '') + (meta.length ? '<div style="font-size:10px;color:var(--muted);margin-top:2px;">' + meta.join(' · ') + '</div>' : '') + '</td>'
        + '<td class="std-rowend"><div style="display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap;">' + acts + '</div></td></tr>';
    }).join('');
    host.innerHTML = '<div class="std-table-card"><div class="std-scroll"><table class="std-table"><thead><tr><th>Invoice</th><th>Total</th><th>Status</th><th></th></tr></thead><tbody>' + rows + '</tbody></table></div></div>';
  }
  window.invFilter = function(status){ window._nicInvFilter = status || 'all'; _nicRenderInvTable(); };
  // Finance sub-tabs (TIC-style): swap which .fin-subpanel is shown.
  window.finTab = function(name){
    name = name || 'invoices';
    Array.prototype.forEach.call(document.querySelectorAll('.fin-subtab'), function(b){ b.classList.toggle('active', b.getAttribute('data-fintab') === name); });
    Array.prototype.forEach.call(document.querySelectorAll('.fin-subpanel'), function(p){ p.classList.toggle('active', p.getAttribute('data-finpanel') === name); });
  };
  // Pricing tab sub-sections (Flat plan / Hourly rate / Travel rates).
  window.priceTab = function(name){
    name = name || 'flat';
    Array.prototype.forEach.call(document.querySelectorAll('.price-subtab'), function(b){ b.classList.toggle('active', b.getAttribute('data-pricetab') === name); });
    Array.prototype.forEach.call(document.querySelectorAll('.price-subpanel'), function(p){ p.classList.toggle('active', p.getAttribute('data-pricepanel') === name); });
  };
  window.exportNationInvoices = function(sub){
    var inv = window._nicInvoices || [];
    if (!inv.length){ dlgAlert('No invoices to export.'); return; }
    function cell(v){ v = (v == null ? '' : String(v)); return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
    var out = [['Number', 'Issued', 'Due', 'Total', 'Paid', 'Balance', 'Status'].map(cell).join(',')];
    inv.forEach(function(x){ var c = _invClass(x); out.push([x.number, x.issue_date || '', x.due_date || '', (Number(x.total) || 0).toFixed(2), (Number(x.amount_paid) || 0).toFixed(2), c.bal.toFixed(2), c.overdue ? 'overdue' : c.eff].map(cell).join(',')); });
    try {
      var blob = new Blob([out.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      var a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'invoices-' + (sub || 'nation') + '.csv';
      document.body.appendChild(a); a.click();
      setTimeout(function(){ document.body.removeChild(a); URL.revokeObjectURL(a.href); }, 100);
    } catch (e) { dlgAlert('Could not export: ' + (e && e.message || e)); }
  };
  window.setInvoiceStatus = async function(id, status, sub){
    if (status === 'void' && !(await dlgConfirm('Void this invoice? This cannot be undone.', { title: 'Void invoice', okText: 'Void invoice' }))) return;
    var r = await api('PATCH', '/nation_invoices?id=eq.' + encodeURIComponent(id), { status: status, updated_at: new Date().toISOString() }, 'return=minimal');
    if (r.ok){ await audit('nation_invoice_' + status, sub, id); renderNationInvoices(sub); loadNicSummary(sub); }
  };
  // Re-generate this invoice's PDF from its CURRENT stored data (so interest
  // lines, carried balances, etc. are included) and open it in a new tab.
  window.viewNationInvoice = async function(id, sub){
    var inv = (window._nicInvoices || []).filter(function(x){ return String(x.id) === String(id); })[0];
    if (!inv){ dlgAlert('Invoice not loaded — reopen the Invoices tab and try again.'); return; }
    var n = _nations.filter(function(x){ return x.subdomain === sub; })[0];
    await Promise.all([loadLogoDataUrl(), loadProviderOwner()]);
    ensureJsPdf(function(){
      try {
        var doc = buildInvoicePdf(n, inv);
        var url = URL.createObjectURL(doc.output('blob'));
        window.open(url, '_blank', 'noopener');
      } catch (e){ dlgAlert('Could not open the invoice: ' + String(e && e.message || e)); }
    }, function(){ dlgAlert('Could not load the PDF generator (offline?).'); });
  };
  // Record a (full or partial) payment: accrue amount_paid, stamp the last
  // payment date, and settle the invoice once the balance reaches zero.
  window.invRecordPayment = async function(id, sub){
    var g = await api('GET', '/nation_invoices?id=eq.' + encodeURIComponent(id));
    var inv = (g.ok ? await g.json().catch(function(){ return []; }) : [])[0];
    if (!inv){ dlgAlert('Invoice not found.'); return; }
    var bal = _invBalance(inv);
    // Amount + date captured together; the date defaults to today but can be
    // back-dated when a payment is entered after the fact.
    var res = await dlgForm('Record payment', [
      { key: 'amount', label: 'Amount received (CAD)', inputType: 'number', step: '0.01', defaultValue: bal.toFixed(2),
        validate: function(v){ var f = parseFloat(v); if (isNaN(f) || f <= 0) return 'Enter an amount greater than zero.'; if (f > bal + 0.005) return 'Amount exceeds the outstanding balance (' + _money(bal) + ').'; return ''; } },
      { key: 'date', label: 'Payment received date', inputType: 'date', defaultValue: _dPlus(0),
        validate: function(v){ return /^\d{4}-\d{2}-\d{2}$/.test(v) ? '' : 'Pick the date the payment was received.'; } }
    ], { message: 'Invoice ' + inv.number + ' — total ' + _money(inv.total) + ', balance ' + _money(bal) + '.', okText: 'Record payment' });
    if (res === null) return;
    var amt = res.amount, d = res.date;
    var paid = Math.round(((Number(inv.amount_paid) || 0) + parseFloat(amt)) * 100) / 100;
    var newBal = Math.round(((Number(inv.total) || 0) - paid) * 100) / 100;
    var status = newBal <= 0.005 ? 'paid' : 'sent';
    var r = await api('PATCH', '/nation_invoices?id=eq.' + encodeURIComponent(id), { amount_paid: paid, paid_date: d, status: status, updated_at: new Date().toISOString() }, 'return=minimal');
    if (r.ok){
      await audit('nation_invoice_payment', sub, inv.number + ': ' + _money(parseFloat(amt)) + ' on ' + d + ' (bal ' + _money(newBal) + ')');
      renderNationInvoices(sub); loadNicSummary(sub);
      if (newBal > 0.005) dlgAlert('Payment of ' + _money(parseFloat(amt)) + ' recorded. Remaining balance: ' + _money(newBal) + '.', { title: 'Payment recorded' });
    }
    else { dlgAlert('Could not record the payment.'); }
  };
  // Carry every owing invoice's balance forward as a single line on the next
  // invoice, and mark the source invoices "carried forward" so the balance
  // isn't double-counted. Uses the loaded invoice list.
  window.invCarryForward = async function(sub){
    var owing = (window._nicInvoices || []).filter(_invOwing);
    if (!owing.length){ setMsg('cn-inv-msg', 'No outstanding balances to carry forward.', 'ok'); return; }
    var total = Math.round(owing.reduce(function(a, x){ return a + _invBalance(x); }, 0) * 100) / 100;
    var refs = owing.map(function(x){ return x.number; }).join(', ');
    if (!(await dlgConfirm('Carry ' + _money(total) + ' forward from ' + refs + ' onto this new invoice?\n\nThose invoice(s) will be marked "Carried forward" so the balance is only billed once.', { title: 'Carry forward balance', okText: 'Add line' }))) return;
    window.invAddLine({ d: 'Balance carried forward (' + refs + ')', q: 1, p: total });
    window._nicCarryIds = owing.map(function(x){ return x.id; });
    setMsg('cn-inv-msg', 'Carried ' + _money(total) + ' forward as a line. It will be billed when you create this invoice.', 'ok');
  };
  // Generate a past-due interest charge (Section 7.4: 1%/month) and add it as a
  // line item. Interest is assessed as of the payment date if recorded, else
  // today. Applies only when more than 30 days past the due date. Idempotent:
  // any prior interest line is recomputed, not stacked.
  window.invAddInterest = async function(id, sub){
    var r = await api('GET', '/nation_invoices?id=eq.' + encodeURIComponent(id));
    var inv = (r.ok ? await r.json().catch(function(){ return []; }) : [])[0];
    if (!inv){ dlgAlert('Invoice not found.'); return; }
    if (!inv.due_date){ dlgAlert('This invoice has no due date, so overdue interest cannot be computed. Set a due date first.'); return; }
    var asOf = inv.paid_date || _dPlus(0);
    var days = Math.floor((Date.parse(asOf) - Date.parse(inv.due_date)) / 86400000);
    if (days <= 30){
      dlgAlert('As of ' + asOf + ', this invoice is ' + (days < 0 ? Math.abs(days) + ' day(s) before the due date' : days + ' day(s) past due') + '. Per Section 7.4, interest applies only to amounts more than 30 days overdue.', { title: 'No interest added' });
      return;
    }
    // Base = existing non-interest lines; interest accrues on the pre-tax,
    // post-discount amount (the discount is what the nation actually owed).
    var base = (inv.line_items || []).filter(function(l){ return !l.interest; });
    var baseSubtotal = Math.round(base.reduce(function(a, l){ return a + (Number(l.qty) || 0) * (Number(l.unit_price) || 0); }, 0) * 100) / 100;
    // Discount anchors to the PERIOD FEE only — never the carried-forward
    // balance (same rule as the recurring-invoices generator; recomputing it
    // over the carried line silently inflated the stored discount).
    var carriedSub = _carriedSubtotal(base);
    var feeSub = Math.round((baseSubtotal - carriedSub) * 100) / 100;
    var discount = _calcDiscount(feeSub, inv.discount_type, Number(inv.discount_value) || 0);
    var principal = Math.round((baseSubtotal - discount) * 100) / 100;
    var months = days / 30;
    var interest = Math.round(principal * INTEREST_MONTHLY * months * 100) / 100;
    if (interest <= 0){ dlgAlert('Computed interest is $0.00 — nothing to add.'); return; }
    if (!(await dlgConfirm('Invoice ' + inv.number + ' is ' + days + ' days past the due date (' + inv.due_date + '), assessed as of ' + asOf + '.\n\nInterest at 1%/month (12.68%/yr) on ' + _money(principal) + ' = ' + _money(interest) + '.\n\nAdd this as a line item?', { title: 'Add past-due interest', okText: 'Add interest' }))) return;
    var line = { description: 'Interest — ' + days + ' days past due at 1%/month (Section 7.4), assessed ' + asOf, qty: 1, unit_price: interest, interest: true };
    var lines = base.concat([line]);
    var subtotal = Math.round(lines.reduce(function(a, l){ return a + (Number(l.qty) || 0) * (Number(l.unit_price) || 0); }, 0) * 100) / 100;
    var taxRate = Number(inv.tax_rate) || 0;
    // Tax on the discounted fee + interest only — the carried balance is
    // already tax-inclusive and must never be re-taxed.
    var taxable = Math.round((subtotal - carriedSub - discount) * 100) / 100;
    var tax = Math.round(taxable * taxRate) / 100;
    var total = Math.round((subtotal - discount + tax) * 100) / 100;
    var _patch = { line_items: lines, subtotal: subtotal, tax: tax, total: total, updated_at: new Date().toISOString() };
    if (discount > 0) _patch.discount = discount;
    var pr = await api('PATCH', '/nation_invoices?id=eq.' + encodeURIComponent(id), _patch, 'return=minimal');
    if (pr.ok){
      await audit('nation_invoice_interest', sub, inv.number + ': ' + _money(interest) + ' (' + days + 'd)');
      renderNationInvoices(sub); loadNicSummary(sub);
      dlgAlert('Interest of ' + _money(interest) + ' added to ' + inv.number + '. New total: ' + _money(total) + '. Click the invoice number to view the updated PDF.', { title: 'Interest added' });
    }
    else { dlgAlert('Could not add the interest line.'); }
  };
  window.createNationInvoice = function(sub, id){
    var n = _nations.filter(function(x){ return String(x.id) === String(id); })[0];
    var lines = _collectInvLines();
    if (!lines.length){ setMsg('cn-inv-msg', 'Add at least one line with a description and amount.'); return; }
    var taxRate = parseFloat((document.getElementById('cn-inv-tax') || {}).value || '0') || 0;
    var due = (document.getElementById('cn-inv-due') || {}).value || _dPlus(30);
    var inotes = (document.getElementById('cn-inv-notes') || {}).value || '';
    var discType  = ((document.getElementById('cn-inv-disc-type') || {}).value || '') || null;
    var discValue = parseFloat((document.getElementById('cn-inv-disc-value') || {}).value || '0') || 0;
    var discLabel = ((document.getElementById('cn-inv-disc-label') || {}).value || '').trim();
    if (discType === 'percent' && discValue > 100){ setMsg('cn-inv-msg', 'Percent discount cannot exceed 100%.'); return; }
    var subtotal = Math.round(lines.reduce(function(a, l){ return a + (l.qty * l.unit_price); }, 0) * 100) / 100;
    // Discount + tax come off the CURRENT charges only. A carried-forward
    // balance (added via "+ Carry forward") is an already-tax-inclusive prior
    // total — discounting or re-taxing it double-counts (recurring-billing rule).
    var carriedSub2 = _carriedSubtotal(lines);
    var feeSub2 = Math.round((subtotal - carriedSub2) * 100) / 100;
    var discount = _calcDiscount(feeSub2, discType, discValue);
    var taxable = Math.round((feeSub2 - discount) * 100) / 100;
    var tax = Math.round(taxable * taxRate) / 100;
    var total = Math.round((subtotal - discount + tax) * 100) / 100;
    setMsg('cn-inv-msg', 'Creating...', 'ok');
    ensureJsPdf(async function(){
      try {
        var number = await nextInvoiceNumber();
        var today = new Date().toISOString().slice(0, 10);
        var inv = { subdomain: sub, number: number, issue_date: today, due_date: due, currency: 'CAD',
                    line_items: lines, subtotal: subtotal, tax_rate: taxRate, tax: tax, total: total,
                    amount_paid: 0, status: 'draft', notes: inotes, created_by: jwtEmail() };
        // Discount columns are only sent when one applies, so invoice creation
        // keeps working on a platform DB that predates nation_invoice_discounts.sql.
        if (discount > 0){ inv.discount_type = discType; inv.discount_value = discValue; inv.discount = discount; inv.discount_label = discLabel || null; }
        var r = await api('POST', '/nation_invoices', inv, 'return=minimal');
        if (!r.ok){ var t = await r.text(); setMsg('cn-inv-msg', /duplicate|unique/i.test(t) ? 'Number collision, try again.' : 'Could not save invoice.'); return; }
        // Stamp the fed time entries billed NOW — the invoice (with its time-entry
        // line items) is committed, so if buildInvoicePdf throws below, the entries
        // must still be marked billed or the next invoice would re-add + double-bill
        // them. The PDF can be regenerated from the invoice via the View action.
        await _markTimeEntriesBilled(number);
        // Settle any invoices whose balance was carried onto this one, so the
        // outstanding amount isn't billed twice.
        var carried = window._nicCarryIds || [];
        for (var ci = 0; ci < carried.length; ci++){
          try { await api('PATCH', '/nation_invoices?id=eq.' + encodeURIComponent(carried[ci]), { status: 'carried', notes: ('Carried forward into ' + number), updated_at: new Date().toISOString() }, 'return=minimal'); } catch(e){}
        }
        if (carried.length) await audit('nation_invoice_carried', sub, carried.length + ' invoice(s) -> ' + number);
        window._nicCarryIds = null;
        await Promise.all([loadLogoDataUrl(), loadProviderOwner()]);
        var doc = buildInvoicePdf(n, inv);
        var fname = number + '.pdf';
        var blob = doc.output('blob');
        var viewUrl = URL.createObjectURL(blob);
        doc.save(fname);
        try { await uploadDoc(sub, new File([blob], fname, { type: 'application/pdf' }), 'invoice'); } catch(e){}
        await audit('nation_invoice_created', sub, number);
        setMsgWithView('cn-inv-msg', 'Invoice ' + number + ' created and filed in Documents.', viewUrl);
        document.getElementById('cn-inv-lines').innerHTML = ''; invAddLine();
        var tn = document.getElementById('cn-inv-notes'); if (tn) tn.value = '';
        var dt = document.getElementById('cn-inv-disc-type');  if (dt) dt.value = '';
        var dv = document.getElementById('cn-inv-disc-value'); if (dv) dv.value = '';
        var dl2 = document.getElementById('cn-inv-disc-label'); if (dl2) dl2.value = '';
        renderNationInvoices(sub); renderNationDocsCard(sub); loadNicSummary(sub);
      } catch (e){ setMsg('cn-inv-msg', 'Could not create: ' + String(e && e.message || e)); }
    }, function(){ setMsg('cn-inv-msg', 'Could not load the PDF generator (offline?).'); });
  };

  function buildInvoicePdf(nation, inv){
    var jsPDF = window.jspdf.jsPDF;
    var doc = new jsPDF({ unit: 'pt', format: 'letter' });
    var M = 56, W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), y = M;
    function t(s, x, yy, o){ o = o || {}; doc.setFont('helvetica', o.style || 'normal'); doc.setFontSize(o.size || 10); if (o.color) doc.setTextColor(o.color[0], o.color[1], o.color[2]); else doc.setTextColor(20, 20, 20); doc.text(String(s), x, yy, o.align ? { align: o.align } : undefined); }
    // Header -- logo (if preloaded) at top-left, provider block beside it.
    // Business name / address / phone / email come from the editable Owner
    // record (Resellers -> Owner), each field falling back to the PROVIDER
    // constant when blank. "Housing Management Platform" stays a fixed product
    // descriptor.
    var ow = _provOwner || {};
    var pName  = ow.operating_as || PROVIDER.name;
    var pAddr1 = ow.street || PROVIDER.addr1;
    var pCity  = [ow.city, [ow.province, ow.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
    var pAddr2 = pCity || PROVIDER.addr2;
    var pPhone = ow.phone || PROVIDER.phone;
    var pEmail = ow.email || PROVIDER.email;
    var hx = M;
    if (_logoData){
      try {
        // Size the logo from its real aspect ratio so it isn't squished into a
        // square, and scale it up to sit level with the provider text block
        // (title + 3 lines, ~55pt tall). Target ~50pt tall, width capped at
        // 150pt so a wide wordmark doesn't crowd the title; vertically centred.
        var _lp = doc.getImageProperties(_logoData);
        var _lh = 50, _lw;
        if (_lp && _lp.width && _lp.height) {
          _lw = (_lp.width / _lp.height) * _lh;
          if (_lw > 150) { _lw = 150; _lh = (_lp.height / _lp.width) * _lw; }
        } else { _lw = _lh; } // unknown dims -> square fallback
        var _ltop = (y + 15) - _lh / 2;           // centre against the text block
        doc.addImage(_logoData, 'PNG', M, _ltop, _lw, _lh);
        hx = M + _lw + 14;
      } catch (e){
        try { doc.addImage(_logoData, 'PNG', M, y - 11, 40, 40); hx = M + 52; } catch (e2){}
      }
    }
    t(pName, hx, y, { style: 'bold', size: 16 });
    t('INVOICE', W - M, y, { style: 'bold', size: 18, align: 'right', color: [120, 120, 120] });
    y += 16; t('Housing Management Platform', hx, y, { size: 10, color: [110, 110, 110] });
    t(inv.number, W - M, y, { size: 11, align: 'right' });
    y += 13; t(pAddr1 + ', ' + pAddr2, hx, y, { size: 9, color: [110, 110, 110] });
    y += 12; t(pPhone + '   ·   ' + pEmail, hx, y, { size: 9, color: [110, 110, 110] });
    y += 20; doc.setDrawColor(220); doc.line(M, y, W - M, y); y += 20;
    // Bill to + meta
    t('BILL TO', M, y, { style: 'bold', size: 9, color: [120, 120, 120] });
    t('DETAILS', W - 200, y, { style: 'bold', size: 9, color: [120, 120, 120] });
    y += 14;
    t(nation ? nation.display_name : '', M, y, { style: 'bold', size: 11 });
    t('Issue date: ' + (inv.issue_date || ''), W - 200, y, { size: 10 });
    y += 14;
    if (nation && nation.subdomain) t(nation.subdomain + '.fnhub.app', M, y, { size: 10, color: [110, 110, 110] });
    if (inv.due_date) { t('Due date:  ' + inv.due_date, W - 200, y, { size: 10 }); }
    y += 26;
    // Table header
    var cX = M, cQty = W - M - 190, cUnit = W - M - 110, cAmt = W - M;
    doc.setFillColor(245, 245, 242); doc.rect(M - 6, y - 12, W - M * 2 + 12, 22, 'F');
    t('Description', cX, y, { style: 'bold', size: 9, color: [90, 90, 90] });
    t('Qty', cQty, y, { style: 'bold', size: 9, align: 'right', color: [90, 90, 90] });
    t('Unit', cUnit, y, { style: 'bold', size: 9, align: 'right', color: [90, 90, 90] });
    t('Amount', cAmt, y, { style: 'bold', size: 9, align: 'right', color: [90, 90, 90] });
    y += 20;
    // Line items. When any line is tagged to a project, GROUP by project (ordered
    // by project number -- the label starts with the number) with a per-group
    // subtotal; lines with no project fall into a trailing "General / no project"
    // group. A subscription-only / untagged invoice renders flat as before.
    function _lineAmt(l){ return (Number(l.qty) || 0) * (Number(l.unit_price) || 0); }
    function _drawLine(l){
      var lines = doc.splitTextToSize(String(l.description), cQty - cX - 16);
      for (var i = 0; i < lines.length; i++){ t(lines[i], cX, y + i * 13, { size: 10 }); }
      t(String(l.qty), cQty, y, { size: 10, align: 'right' });
      t(_money(l.unit_price), cUnit, y, { size: 10, align: 'right' });
      t(_money(_lineAmt(l)), cAmt, y, { size: 10, align: 'right' });
      y += Math.max(lines.length * 13, 16) + 4;
      if (y > H - 140) { doc.addPage(); y = M; }
    }
    var _items = inv.line_items || [];
    var _anyProj = _items.some(function(l){ return l.project && String(l.project).trim(); });
    if (!_anyProj){
      _items.forEach(_drawLine);
    } else {
      var GEN = 'General / no project', _grp = {}, _keys = [];
      _items.forEach(function(l){
        var k = (l.project && String(l.project).trim()) || GEN;
        if (!_grp[k]){ _grp[k] = []; _keys.push(k); }
        _grp[k].push(l);
      });
      _keys = _keys.filter(function(k){ return k !== GEN; }).sort();   // by project number (label starts with it)
      if (_grp[GEN]) _keys.push(GEN);                                   // untagged lines last
      _keys.forEach(function(k){
        if (y > H - 160){ doc.addPage(); y = M; }
        // Group header (warm shaded band + bold project label).
        doc.setFillColor(250, 246, 234); doc.rect(M - 6, y - 11, W - M * 2 + 12, 20, 'F');
        t(k, cX, y, { style: 'bold', size: 10, color: [60, 60, 60] });
        y += 20;
        var _gs = 0;
        _grp[k].forEach(function(l){ _gs += _lineAmt(l); _drawLine(l); });
        // Per-group subtotal (short project ref: the numbers before the name).
        doc.setDrawColor(230); doc.line(cQty - 10, y - 2, cAmt, y - 2);
        var _ref = (k === GEN) ? GEN : (k.indexOf(' - ') !== -1 ? k.split(' - ')[0] : k);
        t('Subtotal — ' + _ref, cUnit, y + 10, { size: 9, style: 'bold', align: 'right', color: [90, 90, 90] });
        t(_money(_gs), cAmt, y + 10, { size: 9, style: 'bold', align: 'right' });
        y += 24;
      });
    }
    doc.setDrawColor(225); doc.line(cQty - 10, y, cAmt, y); y += 16;
    function totalRow(label, val, bold){ t(label, cUnit, y, { size: bold ? 11 : 10, align: 'right', style: bold ? 'bold' : 'normal' }); t(val, cAmt, y, { size: bold ? 11 : 10, align: 'right', style: bold ? 'bold' : 'normal' }); y += bold ? 18 : 15; }
    totalRow('Subtotal', _money(inv.subtotal));
    if (Number(inv.discount) > 0.005){
      var _dl = inv.discount_label ? String(inv.discount_label)
              : (inv.discount_type === 'percent' ? (Number(inv.discount_value) + '%') : '');
      totalRow('Discount' + (_dl ? ' - ' + _dl : ''), '-' + _money(inv.discount));
    }
    if (Number(inv.tax_rate)) totalRow('Tax (' + inv.tax_rate + '%)', _money(inv.tax));
    totalRow('Total (' + inv.currency + ')', _money(inv.total), true);
    // Payment status: show amount received + balance due once a payment exists.
    var _paid = Number(inv.amount_paid) || 0;
    if (_paid > 0.005){
      var _bal = Math.round(((Number(inv.total) || 0) - _paid) * 100) / 100;
      totalRow('Amount paid' + (inv.paid_date ? ' (' + inv.paid_date + ')' : ''), '-' + _money(_paid));
      totalRow(_bal <= 0.005 ? 'Balance due — PAID IN FULL' : 'Balance due', _money(_bal), true);
    }
    if (inv.notes){ y += 14; t('Notes', M, y, { style: 'bold', size: 9, color: [120, 120, 120] }); y += 14; doc.splitTextToSize(String(inv.notes), W - M * 2).forEach(function(ln){ t(ln, M, y, { size: 10 }); y += 13; }); }
    // Standard terms -- printed on every invoice.
    if (y > H - 130) { doc.addPage(); y = M; }
    y += 16; t('Terms', M, y, { style: 'bold', size: 9, color: [120, 120, 120] }); y += 14;
    ['Payment due within 30 days of invoice date.',
     'Amounts more than 30 days overdue may bear interest at 1% per month (12.68% annually).',
     'All amounts are in Canadian dollars, plus applicable taxes if any.'
    ].forEach(function(line){
      doc.splitTextToSize(line, W - M * 2).forEach(function(ln){ t(ln, M, y, { size: 9, color: [90, 90, 90] }); y += 12; });
    });
    t(pName + ' - Housing Management Platform', M, H - 26, { size: 8, color: [130, 130, 130] });
    return doc;
  }

  // ---- Recurring billing schedule --------------------------------------------
  var BILL_CADENCE = [['monthly', 'Monthly'], ['annual', 'Annual']];
  window._nicBilling = null;
  // The schedule's line item is chosen from the fee schedule (same catalog as
  // manual invoices). Picking a fee fills the amount; a previously-saved custom
  // description is preserved as its own selected option.
  function _billFeeSelectHtml(selDesc){
    var groups = [], found = false;
    FEE_SCHEDULE.forEach(function(it){
      var gi = null; for (var k = 0; k < groups.length; k++){ if (groups[k].g === it.g){ gi = groups[k]; break; } }
      if (!gi){ gi = { g: it.g, items: [] }; groups.push(gi); }
      gi.items.push(it);
    });
    var opts = groups.map(function(g){
      return '<optgroup label="' + esc(g.g) + '">' + g.items.map(function(it){
        var sel = (it.d === selDesc); if (sel) found = true;
        var price = it.custom ? 'enter amount' : (it.hours ? _money(feePrice(it.d)) + '/hr' : _money(it.p));
        return '<option value="' + esc(it.d) + '" data-amt="' + (it.custom ? '' : it.p) + '"' + (sel ? ' selected' : '') + '>' + esc(it.d) + '  —  ' + price + '</option>';
      }).join('') + '</optgroup>';
    }).join('');
    var custom = (selDesc && !found) ? '<option value="' + esc(selDesc) + '" data-amt="" selected>' + esc(selDesc) + ' (custom)</option>' : '';
    return '<select id="cn-bill-desc">' + custom + opts + '</select>';
  }
  window._billApplyFee = function(sel){
    var opt = sel && sel.options[sel.selectedIndex];
    var amt = opt && opt.getAttribute('data-amt');
    if (amt){ var a = document.getElementById('cn-bill-amount'); if (a) a.value = amt; }
  };
  // Advance a YYYY-MM-DD by the cadence, holding the anchor day-of-month.
  function _advanceBillDate(day, cadence, anchor){
    var d = new Date(day + 'T00:00:00Z');
    var wantDay = (anchor && anchor >= 1 && anchor <= 31) ? anchor : d.getUTCDate();
    if (cadence === 'annual') d.setUTCFullYear(d.getUTCFullYear() + 1); else d.setUTCMonth(d.getUTCMonth() + 1);
    var last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(wantDay, last));
    return d.toISOString().slice(0, 10);
  }
  async function renderNationBilling(sub){
    var host = document.getElementById('cn-billing'); if (!host) return;
    var r = await api('GET', '/nation_billing?subdomain=eq.' + encodeURIComponent(sub) + '&order=created_at.asc&limit=1');
    var row = (r.ok ? await r.json().catch(function(){ return []; }) : [])[0] || null;
    window._nicBilling = row;
    // "Next scheduled" Finance KPI (tile lives in the finance panel's KPI strip).
    var _cadLabel = row ? ((BILL_CADENCE.filter(function(c){ return c[0] === row.cadence; })[0] || [])[1] || row.cadence) : '';
    _finKpi('kpi-fin-next', row ? (row.next_run_date ? esc(row.next_run_date) : '&mdash;') : 'None',
      row ? (esc(_cadLabel) + (row.active ? '' : ' &middot; paused')) : 'no schedule yet');
    var b = row || { cadence: 'monthly', description: '', unit_amount: '', tax_rate: 0, next_run_date: _dPlus(30), anchor_day: '', due_days: 30, auto_send: false, recipient_email: '', cc_emails: '', active: true, discount_type: '', discount_value: '', discount_label: '' };
    var cadOpts = BILL_CADENCE.map(function(c){ return '<option value="' + c[0] + '"' + (b.cadence === c[0] ? ' selected' : '') + '>' + c[1] + '</option>'; }).join('');
    var g2 = 'display:grid;grid-template-columns:1fr 1fr;gap:10px;';
    var statusLine = row
      ? '<div style="font-size:12px;margin-bottom:8px;">'
        + (row.active ? '<span class="pill active">Active</span>' : '<span class="pill suspended">Paused</span>')
        + ' &middot; next invoice <b>' + esc(row.next_run_date) + '</b>'
        + (row.last_invoice ? ' &middot; last ' + esc(row.last_invoice) + ' on ' + esc(row.last_run_date || '') : '')
        + '</div>'
      : '<div style="font-size:12px;color:var(--muted);margin-bottom:8px;">No schedule yet &mdash; fill this in and Save to start automated billing.</div>';
    // Stale-price guard: a saved schedule keeps billing its stored amount even
    // after the fee schedule changes, so flag any drift between the saved
    // unit_amount and the CURRENT price of the selected (non-custom) line.
    var staleWarn = '';
    if (row && b.description){
      for (var fi = 0; fi < FEE_SCHEDULE.length; fi++){
        var fit = FEE_SCHEDULE[fi];
        if (fit.d === b.description && !fit.custom){
          if (Math.abs((Number(b.unit_amount) || 0) - fit.p) > 0.005){
            staleWarn = '<div style="background:#fffbeb;border:1px solid #fde68a;color:#7a5c00;border-radius:9px;padding:9px 11px;margin-bottom:10px;font-size:12px;line-height:1.5;">'
              + '&#9888;&#65039; The saved amount (<b>' + _money(Number(b.unit_amount) || 0) + '</b>) no longer matches the current fee schedule price for this line (<b>' + _money(fit.p) + '</b>). '
              + 'Re-select the line item (which refills the amount) or adjust the amount, then Save &mdash; until then, generated invoices keep billing the saved amount.</div>';
          }
          break;
        }
      }
    }
    host.innerHTML = statusLine + staleWarn
      + '<div style="' + g2 + '">'
      +   '<div><label>Cadence</label><select id="cn-bill-cadence">' + cadOpts + '</select></div>'
      +   '<div><label>Next invoice date</label><input id="cn-bill-next" type="date" value="' + esc(b.next_run_date || '') + '"/></div>'
      + '</div>'
      + '<label style="display:flex;align-items:flex-start;gap:8px;margin-top:4px;cursor:pointer;font-weight:600;"><input type="checkbox" id="cn-bill-dynamic" style="width:auto;margin-top:3px;"' + (b.dynamic ? ' checked' : '') + ' data-act="bill-dyn-toggle" data-sub="' + esc(sub) + '"/> <span><b>Dynamic pricing</b> &mdash; each invoice prices itself from the app: the <b>flat per-home subscription</b> ($4,560 base + $2/home/mo) from the nation\'s <b>reported home count</b> (Settings &rarr; Nation usage reporting) plus add-on lines for modules <b>explicitly licensed</b> (AI Staff Assistant, SMS). The line item + amount below become the fallback used only when no home count has been reported.</span></label>'
      + '<div id="cn-bill-dyn-preview" style="display:' + (b.dynamic ? 'block' : 'none') + ';background:var(--accent-light);border:1px solid #A9C4BA;border-radius:9px;padding:9px 11px;margin:8px 0 2px;font-size:12px;line-height:1.6;">Loading live preview&hellip;</div>'
      + '<label>Line item (fee schedule)' + (b.dynamic ? ' <span style="font-weight:400;color:var(--muted);">(fallback only while Dynamic is on)</span>' : '') + '</label>' + _billFeeSelectHtml(b.description)
      + '<div style="' + g2 + '">'
      +   '<div><label>Amount per period (CAD)</label><input id="cn-bill-amount" type="number" step="0.01" value="' + esc(b.unit_amount === '' ? '' : b.unit_amount) + '"/></div>'
      +   '<div><label>Tax rate (%)</label><input id="cn-bill-tax" type="number" step="0.01" value="' + esc(b.tax_rate || 0) + '"/></div>'
      + '</div>'
      + '<div style="display:grid;grid-template-columns:150px 110px 1fr;gap:10px;">'
      +   '<div><label>Discount</label><select id="cn-bill-disc-type">'
      +     '<option value=""' + (!b.discount_type ? ' selected' : '') + '>None</option>'
      +     '<option value="percent"' + (b.discount_type === 'percent' ? ' selected' : '') + '>Percent (%)</option>'
      +     '<option value="fixed"' + (b.discount_type === 'fixed' ? ' selected' : '') + '>Fixed ($)</option>'
      +   '</select></div>'
      +   '<div><label>Value</label><input id="cn-bill-disc-value" type="number" step="0.01" min="0" value="' + esc(b.discount_value || '') + '"/></div>'
      +   '<div><label>Reason shown on invoice (optional)</label><input id="cn-bill-disc-label" value="' + esc(b.discount_label || '') + '" placeholder="e.g. Multi-nation partnership discount"/></div>'
      + '</div>'
      + '<div class="sub" style="font-size:11px;margin:2px 0 0;">Standing discount for this nation: taken off the period fee <b>before tax</b> on every generated invoice (carried-forward balances are never re-discounted), and printed as its own line.</div>'
      + '<div style="' + g2 + '">'
      +   '<div><label>Bill on day of month (1-28, optional)</label><input id="cn-bill-anchor" type="number" min="1" max="28" value="' + esc(b.anchor_day || '') + '"/></div>'
      +   '<div><label>Payment due (days)</label><input id="cn-bill-due" type="number" min="0" value="' + esc(b.due_days == null ? 30 : b.due_days) + '"/></div>'
      + '</div>'
      + '<label style="display:flex;align-items:center;gap:8px;margin-top:10px;cursor:pointer;font-weight:600;"><input type="checkbox" id="cn-bill-carry" style="width:auto;"' + (b.carry_forward ? ' checked' : '') + '/> <span>Carry any prior unpaid balance forward onto each generated invoice</span></label>'
      + '<div style="font-size:11px;color:var(--muted);margin:2px 0 0 26px;">When on, each auto-invoice adds a "Balance carried forward" line for every still-owing invoice and marks those as carried, so the nation sees one running total owing.</div>'
      + '<label style="display:flex;align-items:center;gap:8px;margin-top:10px;cursor:pointer;font-weight:600;"><input type="checkbox" id="cn-bill-autosend" style="width:auto;"' + (b.auto_send ? ' checked' : '') + '/> <span>Auto-send the invoice by email when generated</span></label>'
      + '<div style="' + g2 + '">'
      +   '<div><label>Billing email</label><input id="cn-bill-email" type="email" value="' + esc(b.recipient_email || '') + '" placeholder="finance@nation.ca"/></div>'
      +   '<div><label>CC (comma-separated, optional)</label><input id="cn-bill-cc" value="' + esc(b.cc_emails || '') + '"/></div>'
      + '</div>'
      + '<div class="msg" id="cn-bill-msg"></div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px;">'
      +   '<button class="btn" type="button" data-act="bill-save" data-sub="' + esc(sub) + '">Save schedule</button>'
      +   (row ? '<button class="btn ghost" type="button" data-act="bill-toggle" data-sub="' + esc(sub) + '">' + (row.active ? 'Pause' : 'Resume') + '</button>' : '')
      +   '<button class="btn ghost" type="button" data-act="bill-draft" data-sub="' + esc(sub) + '">Preview draft invoice</button>'
      +   (row ? '<button class="btn ghost" type="button" data-act="bill-run" data-sub="' + esc(sub) + '">Generate now</button>' : '')
      + '</div>';
    // Wire the fee-schedule select programmatically (admin CSP blocks inline handlers).
    var _feeSel = document.getElementById('cn-bill-desc');
    if (_feeSel) _feeSel.onchange = function(){ window._billApplyFee(_feeSel); };
    if (b.dynamic) _billDynPreview(sub);
  }
  // ---- Dynamic billing lines (client side) -----------------------------------
  // Mirrors recurring-invoices' dynamic branch, pricing the subscription from the
  // flat per-home plan (FLAT_PLAN) by the nation's reported home count. Returns {lines}.
  function _dynBillingLines(n, usage, cadence, fallback){
    var monthly = cadence !== 'annual';
    var mult = monthly ? 1 : 12;
    var lines = [];
    var homes = (usage && usage.units_count != null) ? Number(usage.units_count) : null;
    var asOf = (usage && usage.reported_at) ? String(usage.reported_at).slice(0, 10) : '';
    if (homes != null && isFinite(homes) && homes >= 0){
      lines.push({ description: 'Nation Pathways subscription - flat plan ('
        + homes + ' home' + (homes === 1 ? '' : 's') + ' on record' + (asOf ? ' as of ' + asOf : '') + ', ' + (monthly ? 'monthly' : 'annual') + ')',
        qty: 1, unit_price: monthly ? flatSubMonthly(homes) : flatSubAnnual(homes) });
    } else {
      lines.push({ description: (fallback && fallback.description || 'Nation Pathways subscription')
        + ' (dynamic: home count not yet reported - open Settings -> Nation in the app)',
        qty: 1, unit_price: Math.round((Number(fallback && fallback.unit_amount) || 0) * 100) / 100 });
    }
    // Add-ons bill ONLY on explicit licensed=true (absent = default-licensed
    // for module GATING, which must never auto-bill).
    var lic = (n && n.modules_licensed) || {};
    var aiTok = ((usage && Number(usage.ai_input_tokens)) || 0) + ((usage && Number(usage.ai_output_tokens)) || 0);
    if (lic.ai_assistant === true){
      lines.push({ description: 'AI Staff Assistant (per month)', qty: mult, unit_price: feePrice('AI Staff Assistant (per month)') || 150 });
      // Published overage: $15 per additional 1,000,000 tokens beyond the
      // included 3,000,000 -- only accrues when the nation's cap was raised
      // (the fair-use cap pauses the assistant at the limit). Monthly only.
      if (monthly && aiTok > 3000000){
        var overM = Math.round(((aiTok - 3000000) / 1000000) * 100) / 100;
        lines.push({ description: 'AI tokens beyond the included 3,000,000 (' + aiTok.toLocaleString('en-CA') + ' used on record' + (asOf ? ' as of ' + asOf : '') + '; per additional 1,000,000)', qty: overM, unit_price: feePrice('AI tokens beyond the included 3,000,000 (per additional 1,000,000)') || 15 });
      }
    }
    var smsN = (usage && usage.sms_month_count != null) ? Number(usage.sms_month_count) : null;
    if (lic.sms_notifications === true){
      lines.push({ description: 'Text-message notifications (per month, incl. 500 texts)', qty: mult, unit_price: feePrice('Text-message notifications (per month, incl. 500 texts)') || 25 });
      // Published overage: $0.05/text beyond the included 500 -- monthly
      // cadence only (an annual invoice cannot carry one month's count).
      if (monthly && smsN != null && smsN > 500){
        lines.push({ description: 'Text messages beyond the included 500 (' + smsN + ' sent on record' + (asOf ? ' as of ' + asOf : '') + ')', qty: smsN - 500, unit_price: 0.05 });
      }
    }
    return { lines: lines, homes: homes, asOf: asOf, lic: lic, smsN: smsN, aiTokens: aiTok };
  }
  function _dynLinesSubtotal(lines){
    return Math.round(lines.reduce(function(a, l){ return a + (Number(l.qty) || 0) * (Number(l.unit_price) || 0); }, 0) * 100) / 100;
  }
  async function _billDynPreview(sub){
    var el = document.getElementById('cn-bill-dyn-preview'); if (!el) return;
    var n = _nations.filter(function(x){ return x.subdomain === sub; })[0] || {};
    var usage = null;
    try {
      var r = await api('GET', '/nation_usage?subdomain=eq.' + encodeURIComponent(sub) + '&select=units_count,sms_month_count,ai_input_tokens,ai_output_tokens,reported_at');
      var rows = r.ok ? await r.json().catch(function(){ return []; }) : [];
      usage = rows[0] || null;
    } catch (e){ /* preview is best-effort */ }
    var b = _readBilling();
    var dyn = _dynBillingLines(n, usage, b.cadence, b);
    var sub$ = _dynLinesSubtotal(dyn.lines);
    var rows$ = dyn.lines.map(function(l){
      return '<div style="display:flex;justify-content:space-between;gap:12px;"><span>' + esc(l.description) + (l.qty > 1 ? ' &times; ' + l.qty : '') + '</span><b>' + _money((Number(l.qty)||0) * (Number(l.unit_price)||0)) + '</b></div>';
    }).join('');
    el.innerHTML = '<b>Next invoice will bill:</b>' + rows$
      + '<div style="display:flex;justify-content:space-between;gap:12px;border-top:1px solid #A9C4BA;margin-top:4px;padding-top:4px;"><span>Fee subtotal (before discount/tax)</span><b>' + _money(sub$) + '</b></div>'
      + (dyn.homes == null ? '<div style="color:#7a5c00;margin-top:4px;">&#9888;&#65039; No home count reported yet &mdash; a manager opening <b>Settings &rarr; Nation</b> in the nation app reports it. Until then the fallback line above is billed.</div>'
        : '<div style="color:var(--muted);margin-top:4px;">Home count, licensing and usage are re-read at every generation, so this updates as the nation grows.</div>')
      + (dyn.lic && dyn.lic.ai_assistant !== true ? '<div style="color:var(--muted);margin-top:2px;">AI Staff Assistant: not explicitly licensed &mdash; not billed. License it in the <b>Modules</b> card to add ' + _money(feePrice('AI Staff Assistant (per month)') || 150) + '/mo.</div>' : '')
      + (dyn.lic && dyn.lic.sms_notifications !== true ? '<div style="color:var(--muted);margin-top:2px;">SMS / Text Notifications: not explicitly licensed &mdash; not billed. License it in the <b>Modules</b> card to add ' + _money(feePrice('Text-message notifications (per month, incl. 500 texts)') || 25) + '/mo (incl. 500 texts; $0.05 each after).</div>' : '')
      + (dyn.smsN != null ? '<div style="color:var(--muted);margin-top:2px;">Texts sent this month on record: <b>' + dyn.smsN + '</b> (500 included' + (dyn.smsN > 500 ? '; overage billed above' : '') + ').</div>' : '')
      + (dyn.aiTokens > 0 ? '<div style="color:var(--muted);margin-top:2px;">AI usage this month on record: <b>' + dyn.aiTokens.toLocaleString('en-CA') + '</b> tokens of the 3,000,000 included' + (dyn.aiTokens > 3000000 ? ' &mdash; overage billed above at ' + _money(feePrice('AI tokens beyond the included 3,000,000 (per additional 1,000,000)') || 15) + '/1M.' : ' (beyond that: ' + _money(feePrice('AI tokens beyond the included 3,000,000 (per additional 1,000,000)') || 15) + ' per additional 1,000,000 where the cap is raised; otherwise the assistant pauses).') + '</div>' : '');
  }
  window._billDynToggle = function(sub){
    var on = !!(document.getElementById('cn-bill-dynamic') || {}).checked;
    var el = document.getElementById('cn-bill-dyn-preview');
    if (el) el.style.display = on ? 'block' : 'none';
    if (on) _billDynPreview(sub);
  };

  function _readBilling(){
    function v(id){ var el = document.getElementById(id); return el ? (el.value || '').trim() : ''; }
    function cb(id){ var el = document.getElementById(id); return !!(el && el.checked); }
    return {
      cadence: v('cn-bill-cadence') || 'monthly',
      next_run_date: v('cn-bill-next'),
      description: v('cn-bill-desc'),
      unit_amount: parseFloat(v('cn-bill-amount')) || 0,
      tax_rate: parseFloat(v('cn-bill-tax')) || 0,
      discount_type: (v('cn-bill-disc-type') === 'percent' || v('cn-bill-disc-type') === 'fixed') ? v('cn-bill-disc-type') : null,
      discount_value: parseFloat(v('cn-bill-disc-value')) || 0,
      discount_label: v('cn-bill-disc-label') || null,
      anchor_day: v('cn-bill-anchor') ? parseInt(v('cn-bill-anchor'), 10) : null,
      due_days: v('cn-bill-due') ? parseInt(v('cn-bill-due'), 10) : 30,
      auto_send: cb('cn-bill-autosend'),
      carry_forward: cb('cn-bill-carry'),
      recipient_email: v('cn-bill-email'),
      cc_emails: v('cn-bill-cc'),
      dynamic: cb('cn-bill-dynamic')
    };
  }
  window.saveNationBilling = async function(sub){
    var b = _readBilling();
    if (!b.description){ setMsg('cn-bill-msg', 'Enter a line description.'); return; }
    if (!b.dynamic && !(b.unit_amount > 0)){ setMsg('cn-bill-msg', 'Enter an amount greater than zero.'); return; }
    if (b.discount_type === 'percent' && b.discount_value > 100){ setMsg('cn-bill-msg', 'Percent discount cannot exceed 100%.'); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(b.next_run_date)){ setMsg('cn-bill-msg', 'Pick the next invoice date.'); return; }
    if (b.auto_send && !b.recipient_email){ setMsg('cn-bill-msg', 'Auto-send needs a billing email.'); return; }
    var existing = window._nicBilling, r;
    if (existing){
      b.updated_at = new Date().toISOString();
      r = await api('PATCH', '/nation_billing?id=eq.' + encodeURIComponent(existing.id), b, 'return=minimal');
    } else {
      b.subdomain = sub; b.active = true; b.created_by = jwtEmail();
      r = await api('POST', '/nation_billing', b, 'return=minimal');
    }
    if (r.ok){ setMsg('cn-bill-msg', 'Schedule saved.', 'ok'); await audit('nation_billing_saved', sub, b.cadence + ' ' + _money(b.unit_amount)); renderNationBilling(sub); }
    else { setMsg('cn-bill-msg', 'Could not save the schedule.'); }
  };
  window.toggleNationBilling = async function(sub){
    var existing = window._nicBilling; if (!existing) return;
    var r = await api('PATCH', '/nation_billing?id=eq.' + encodeURIComponent(existing.id), { active: !existing.active, updated_at: new Date().toISOString() }, 'return=minimal');
    if (r.ok){ await audit('nation_billing_' + (existing.active ? 'paused' : 'resumed'), sub, ''); renderNationBilling(sub); }
  };
  // Generate an invoice from the schedule immediately (manual run / test) and
  // advance the schedule the same way the scheduler would. Email (auto_send) is
  // only sent by the automated scheduler, not this manual run.
  // Draft invoice: build the exact PDF the next generation would produce --
  // from the CURRENT form values (saved or not) -- without writing anything:
  // no nation_invoices row, no number consumed, no date advance. Watermarked
  // DRAFT via the number field.
  window.previewDraftBillingInvoice = async function(sub){
    var b = _readBilling();
    var n = _nations.filter(function(x){ return x.subdomain === sub; })[0];
    var lines;
    if (b.dynamic){
      var ur = await api('GET', '/nation_usage?subdomain=eq.' + encodeURIComponent(sub) + '&select=units_count,sms_month_count,ai_input_tokens,ai_output_tokens,reported_at');
      var urows = ur.ok ? await ur.json().catch(function(){ return []; }) : [];
      lines = _dynBillingLines(n, urows[0] || null, b.cadence, b).lines;
    } else {
      if (!(b.unit_amount > 0) || !b.description){ setMsg('cn-bill-msg', 'Pick a line item and amount first (or tick Dynamic pricing).'); return; }
      lines = [{ description: b.description, qty: 1, unit_price: Math.round(b.unit_amount * 100) / 100 }];
    }
    await Promise.all([loadLogoDataUrl(), loadProviderOwner()]);
    setMsg('cn-bill-msg', 'Building draft...', 'ok');
    ensureJsPdf(function(){
      try {
        var subtotal = _dynLinesSubtotal(lines);
        var taxRate = Number(b.tax_rate) || 0;
        var discount = _calcDiscount(subtotal, b.discount_type, Number(b.discount_value) || 0);
        var taxable = Math.round((subtotal - discount) * 100) / 100;
        var tax = Math.round(taxable * taxRate) / 100;
        var tot = Math.round((taxable + tax) * 100) / 100;
        var today = new Date().toISOString().slice(0, 10);
        var inv = { subdomain: sub, number: 'DRAFT', issue_date: today, due_date: _dPlus(Number(b.due_days) || 30), currency: 'CAD',
          line_items: lines, subtotal: subtotal, tax_rate: taxRate, tax: tax, total: tot, amount_paid: 0, status: 'draft',
          notes: 'DRAFT - preview only. Not recorded, no invoice number consumed.' };
        if (discount > 0){ inv.discount_type = b.discount_type; inv.discount_value = Number(b.discount_value) || 0; inv.discount = discount; inv.discount_label = b.discount_label || null; }
        var doc = buildInvoicePdf(n, inv);
        var url = URL.createObjectURL(doc.output('blob'));
        window.open(url, '_blank');
        setMsgWithView('cn-bill-msg', 'Draft built - ' + _money(tot) + ' total. Nothing was recorded.', url);
      } catch (e){ setMsg('cn-bill-msg', 'Could not build the draft: ' + String(e && e.message || e)); }
    }, function(){ setMsg('cn-bill-msg', 'Could not load the PDF generator (offline?).'); });
  };

  window.runNationBilling = async function(sub){
    var b = window._nicBilling; if (!b){ setMsg('cn-bill-msg', 'Save the schedule first.'); return; }
    var n = _nations.filter(function(x){ return x.subdomain === sub; })[0];
    // Dynamic schedules price from live usage + licensing at generation time.
    var _dynLines = null;
    if (b.dynamic){
      var _ur = await api('GET', '/nation_usage?subdomain=eq.' + encodeURIComponent(sub) + '&select=units_count,sms_month_count,ai_input_tokens,ai_output_tokens,reported_at');
      var _urows = _ur.ok ? await _ur.json().catch(function(){ return []; }) : [];
      _dynLines = _dynBillingLines(n, _urows[0] || null, b.cadence, b).lines;
    }
    var _estBase = _dynLines ? _dynLinesSubtotal(_dynLines) : Math.round((Number(b.unit_amount) || 0) * 100) / 100;
    var _estDisc = _calcDiscount(_estBase, b.discount_type, Number(b.discount_value) || 0);
    var total = Math.round((_estBase - _estDisc) * (1 + (Number(b.tax_rate) || 0) / 100) * 100) / 100;
    if (!(await dlgConfirm('Generate an invoice now from this schedule for ' + (n ? n.display_name : sub) + '?\n\nThis creates ' + _money(total) + (_estDisc > 0 ? ' (after a ' + _money(_estDisc) + ' discount)' : '') + ' and advances the next date. Email is only sent by the automated scheduler, not this manual run.', { title: 'Generate now', okText: 'Generate' }))) return;
    setMsg('cn-bill-msg', 'Generating...', 'ok');
    ensureJsPdf(async function(){
      try {
        var subtotal = _dynLines ? _dynLinesSubtotal(_dynLines) : Math.round((Number(b.unit_amount) || 0) * 100) / 100;
        var taxRate = Number(b.tax_rate) || 0;
        var discount = _calcDiscount(subtotal, b.discount_type, Number(b.discount_value) || 0);
        var taxable = Math.round((subtotal - discount) * 100) / 100;
        var tax = Math.round(taxable * taxRate) / 100;
        var tot = Math.round((taxable + tax) * 100) / 100;
        var today = new Date().toISOString().slice(0, 10);
        var due = _dPlus(Number(b.due_days) || 30);
        var number = await nextInvoiceNumber();
        var inv = { subdomain: sub, number: number, issue_date: today, due_date: due, currency: 'CAD',
          line_items: _dynLines || [{ description: b.description, qty: 1, unit_price: subtotal }], subtotal: subtotal, tax_rate: taxRate, tax: tax, total: tot,
          amount_paid: 0, status: 'sent', notes: 'Generated from recurring schedule.', created_by: jwtEmail() };
        if (discount > 0){ inv.discount_type = b.discount_type; inv.discount_value = Number(b.discount_value) || 0; inv.discount = discount; inv.discount_label = b.discount_label || null; }
        var r = await api('POST', '/nation_invoices', inv, 'return=minimal');
        if (!r.ok){ var t = await r.text(); setMsg('cn-bill-msg', /duplicate|unique/i.test(t) ? 'Number collision, try again.' : 'Could not create invoice.'); return; }
        await Promise.all([loadLogoDataUrl(), loadProviderOwner()]);
        var doc = buildInvoicePdf(n, inv); var fname = number + '.pdf'; var blob = doc.output('blob'); var viewUrl = URL.createObjectURL(blob); doc.save(fname);
        try { await uploadDoc(sub, new File([blob], fname, { type: 'application/pdf' }), 'invoice'); } catch(e){}
        var nextRun = _advanceBillDate(b.next_run_date, b.cadence, b.anchor_day);
        await api('PATCH', '/nation_billing?id=eq.' + encodeURIComponent(b.id), { next_run_date: nextRun, last_run_date: today, last_invoice: number, updated_at: new Date().toISOString() }, 'return=minimal');
        await audit('nation_invoice_auto', sub, number + ': ' + _money(tot) + ' (manual run); next ' + nextRun);
        setMsgWithView('cn-bill-msg', 'Invoice ' + number + ' generated. Next invoice on ' + nextRun + '.', viewUrl);
        renderNationBilling(sub); renderNationInvoices(sub); renderNationDocsCard(sub); loadNicSummary(sub);
      } catch (e){ setMsg('cn-bill-msg', 'Could not generate: ' + String(e && e.message || e)); }
    }, function(){ setMsg('cn-bill-msg', 'Could not load the PDF generator (offline?).'); });
  };

  // ---- Event delegation ------------------------------------------------------
  // Every button here is wired through ONE delegated listener keyed on
  // data-act, because this panel's CSP is `script-src 'self'` with NO
  // 'unsafe-inline' (admin/_headers). An inline onclick="..." is silently
  // BLOCKED by the browser -- the button simply does nothing, with only a
  // console CSP violation to show for it. Do not reintroduce inline handlers:
  // add a data-act value and a case below instead.
  // Delegation also survives app.innerHTML re-renders, so nothing needs
  // re-wiring after a view change.
  document.addEventListener('click', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-act]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    var id  = el.getAttribute('data-id') || '';
    switch (act){
      case 'home':          window.adminHome(); break;
      case 'logout':        window.adminLogout(); break;
      case 'reload':        location.reload(); break;
      case 'configure':     window.configureNation(id); break;
      case 'enter':         window.enterNation(id); break;
      case 'supportkey-gen':    window.genSupportKey(el.getAttribute('data-sub') || '', false); break;
      case 'supportkey-rotate': window.genSupportKey(el.getAttribute('data-sub') || '', true); break;
      case 'supportkey-copy':   (function(){ var t = document.getElementById('cn-supportkey-jwk'); if (t){ try { t.select(); } catch(e){} try { navigator.clipboard.writeText(t.value); } catch(e){} setMsg('cn-supportkey-msg', 'Public key copied.', 'ok'); } })(); break;
      case 'save-config':   window.saveNationConfig(id); break;
      case 'status':        window.adminSetStatus(id, el.getAttribute('data-status') || ''); break;
      case 'add-admin':     window.adminAdd(); break;
      case 'mfa-reset':     window.mfaResetSelf(); break;
      case 'set-pw':        window.setMyPassword(); break;
      case 'rm-admin':      window.adminRemove(el.getAttribute('data-email') || ''); break;
      // id is '' from the standalone card, which falls through to the blank
      // wizard; from a Configure page it prefills that nation.
      case 'provision':     window.showProvision(id); break;
      case 'run-provision': window.runProvision(); break;
      case 'fleet-dry':     window.runFleetMigration(true); break;
      case 'fleet-apply':   window.runFleetMigration(false); break;
      case 'agr-save-addr': window.saveNationAgreementAddress(id); break;
      case 'save-subscription': window.saveNationSubscription(id); break;
      case 'sub-use-homes': { var _hv = el.getAttribute('data-homes'); var _hf = document.getElementById('cn-sub-homes-fld'); if (_hf && _hv){ _hf.value = _hv; if (typeof _recomputeSubSummary === 'function') _recomputeSubSummary(); var _hh = document.getElementById('cn-sub-homes-hint'); if (_hh) _hh.innerHTML = 'App reports <b>' + _hv + '</b> homes. <span style="color:var(--ok);">In sync.</span>'; } break; }
      case 'gen-agreement': window.generateNationAgreement(id); break;
      case 'gen-consulting-sla': window.generateConsultingSla(id); break;
      case 'doc-view':      window.viewNationDoc(el.getAttribute('data-path') || ''); break;
      case 'doc-dl':        window.downloadNationDoc(el.getAttribute('data-path') || '', el.getAttribute('data-name') || ''); break;
      case 'doc-del':       window.deleteNationDoc(el.getAttribute('data-id') || '', el.getAttribute('data-path') || '', el.getAttribute('data-sub') || ''); break;
      case 'nic-tab':       window.nicTab(el.getAttribute('data-tab') || ''); break;
      case 'dash-nav':      { var _rl = el.closest && el.closest('.rail'); if (_rl) _rl.classList.remove('open'); window.goDashSection(el.getAttribute('data-tab') || 'nations'); break; }
      case 'rail-toggle':   { var _r = el.closest && el.closest('.rail'); if (_r){ var o = _r.classList.toggle('open'); el.setAttribute('aria-expanded', o ? 'true' : 'false'); } break; }
      case 'print-sop':     window.printOnboardingSop(); break;
      case 'note-add':      window.addNationNote(el.getAttribute('data-sub') || ''); break;
      case 'ai-key-save':   window.saveNationAiKey(el.getAttribute('data-sub') || ''); break;
      case 'ai-limit-save': window.saveNationAiLimit(el.getAttribute('data-sub') || ''); break;
      case 'setup-check':   window.toggleSetupCheck(el); break;
      case 'email-apply':   window.applyNationEmailSecrets(el.getAttribute('data-sub') || ''); break;
      case 'sms-apply':     window.applyNationSmsSecrets(el.getAttribute('data-sub') || ''); break;
      case 'copy-text':     window.copyTextBtn(el); break;
      case 'inv-add-line':  window.invAddLine(); break;
      case 'inv-add-catalog': window.invAddCatalogLine(); break;
      case 'inv-add-sub':     window.invAddSubLine(); break;
      case 'inv-filter':      window.invFilter(el.getAttribute('data-status') || 'all'); break;
      case 'fin-tab':         window.finTab(el.getAttribute('data-fintab') || 'invoices'); break;
      case 'inv-export':      window.exportNationInvoices(el.getAttribute('data-sub') || ''); break;
      case 'proj-add':        window.addNationProject(el.getAttribute('data-sub') || ''); break;
      case 'proj-status':     window.setProjectStatus(id, el.getAttribute('data-status') || 'active', el.getAttribute('data-sub') || ''); break;
      case 'proj-del':        window.deleteNationProject(id, el.getAttribute('data-sub') || ''); break;
      case 'time-add':        window.addTimeEntry(el.getAttribute('data-sub') || ''); break;
      case 'time-del':        window.deleteTimeEntry(id, el.getAttribute('data-sub') || ''); break;
      case 'time-to-inv':     window.addUnbilledTimeToInvoice(el.getAttribute('data-sub') || ''); break;
      case 'tr-km-add':       window.trAddKm(); break;
      case 'tr-km-del':       window.trDelKm(el.getAttribute('data-i') || '0'); break;
      case 'tr-save':         window.trSaveRates(); break;
      case 'tr-scrape':       window.trScrapeRates(); break;
      case 'tr-plat-key-save': window.trSavePlatformKey(); break;
      case 'pr-save-hourly':  window.prSaveHourly(); break;
      case 'price-tab':       window.priceTab(el.getAttribute('data-pricetab') || 'flat'); break;
      case 'inv-del-line':  { var lr = el.closest && el.closest('.inv-line'); if (lr) lr.remove(); break; }
      case 'inv-create':    window.createNationInvoice(el.getAttribute('data-sub') || '', id); break;
      case 'inv-status':    window.setInvoiceStatus(el.getAttribute('data-id') || '', el.getAttribute('data-status') || '', el.getAttribute('data-sub') || ''); break;
      case 'inv-view':      window.viewNationInvoice(el.getAttribute('data-id') || '', el.getAttribute('data-sub') || ''); break;
      case 'inv-pay':       window.invRecordPayment(el.getAttribute('data-id') || '', el.getAttribute('data-sub') || ''); break;
      case 'inv-carry':     window.invCarryForward(el.getAttribute('data-sub') || ''); break;
      case 'bill-save':     window.saveNationBilling(el.getAttribute('data-sub') || ''); break;
      case 'bill-toggle':   window.toggleNationBilling(el.getAttribute('data-sub') || ''); break;
      case 'bill-run':      window.runNationBilling(el.getAttribute('data-sub') || ''); break;
      case 'bill-dyn-toggle': window._billDynToggle(el.getAttribute('data-sub') || ''); break;
      case 'bill-draft':    window.previewDraftBillingInvoice(el.getAttribute('data-sub') || ''); break;
      case 'logo-clear':    { var _lh = document.getElementById('cn-logo'); var _lp = document.getElementById('cn-logo-preview'); var _lf = document.getElementById('cn-logo-file'); var _ln = document.getElementById('cn-logo-name'); if (_lh) _lh.value = ''; if (_lp) _lp.style.backgroundImage = ''; if (_lf) _lf.value = ''; if (_ln) _ln.textContent = ''; break; }
      case 'inv-interest':  window.invAddInterest(el.getAttribute('data-id') || '', el.getAttribute('data-sub') || ''); break;
      case 'ps-refresh':    window.renderPlatformSupport(); break;
      case 'ps-view':       window.psView(id); break;
      case 'ps-status':     window.psSetStatus(id, el.getAttribute('data-status') || ''); break;
    }
  });

  // Helpers shared with reseller.js (loaded after this file). The panel's
  // internals stay closure-private; this is the deliberate, minimal surface.
  window._adminKit = {
    api: api, afetch: afetch, PBASE: PBASE, esc: esc, audit: audit, money: _money, setMsg: setMsg,
    getAT: getAT, STORE: STORE, DOC_BUCKET: DOC_BUCKET,
    setMsgWithView: setMsgWithView, ensureJsPdf: ensureJsPdf, renderMarkerPdf: renderMarkerPdf, loadLogoDataUrl: loadLogoDataUrl,
    dlgAlert: dlgAlert, dlgConfirm: dlgConfirm, dlgPrompt: dlgPrompt, dlgForm: dlgForm,
    estCost: estCost, jwtEmail: jwtEmail, nations: function(){ return _nations; },
    ENTITY_TYPES: ENTITY_TYPES, PROVINCES: PROVINCES, provinceName: provinceName,
    fmtPartyAddress: fmtPartyAddress, partyName: partyName, partyRecital: partyRecital,
    feeScheduleSummary: feeScheduleSummary, clearOwnerCache: clearOwnerCache
  };

  // ---- Boot ------------------------------------------------------------------
  function parseHash(){ var h = (location.hash||'').replace(/^#/,''); if (!h) return null; var o={}; h.split('&').forEach(function(kv){ var p=kv.split('='); if (p[0]) o[decodeURIComponent(p[0])] = decodeURIComponent(p[1]||''); }); return o; }

  if (!PBASE || PBASE.indexOf('REPLACE_WITH') !== -1 || !ANON || ANON.indexOf('REPLACE_WITH') !== -1){
    app.innerHTML = '<div class="center"><h1>Not configured</h1><p class="sub">Set <code>PLATFORM_SUPABASE_URL</code> and <code>PLATFORM_SUPABASE_ANON</code> in <code>admin-config.js</code> (the fnhub-platform project\'s URL + anon key), then reload.</p></div>';
    return;
  }
  var hash = parseHash();
  if (hash && hash.access_token){ setSession(hash.access_token, hash.refresh_token); try { history.replaceState(null,'',REDIRECT); } catch(e){ location.hash=''; } showDashboard(); }
  else if (hash && hash.error){ showLogin(); setTimeout(function(){ setMsg('lmsg', hash.error_description || 'That sign-in link is invalid or expired.'); }, 0); }
  else if (getAT()){ showDashboard(); }
  else { showLogin(); }
})();
