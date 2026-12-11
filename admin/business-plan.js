/* business-plan.js - Platform Admin "Business plan" tab.
 *
 * A working business-plan tool for Proctor Solutions (operating the Nation
 * Pathways platform), anchored in the control-plane admin panel:
 *   - Narrative sections (exec summary, market, competition, team, ...), each
 *     with a "Draft with AI" button that calls the platform-plan-assist Edge
 *     Function; market-facing fields let the model do live web research and
 *     attach citations.
 *   - Financial plan: revenue / expense assumption lines -> a 3-year
 *     projection and a cash-flow forecast (with a runway low-point).
 *   - Budget vs actual: each assumption line can be linked to a bookkeeping GL
 *     account; actuals are read from the ledger (ps_journal_lines) for a chosen
 *     period and compared to the plan.
 *   - Export: a presentable PDF (jsPDF) or a PowerPoint deck (pptxgenjs,
 *     lazy-loaded from cdnjs) for third parties.
 *
 * Schema: supabase/platform/business_plan.sql + supabase/platform/bookkeeping.sql.
 * Uses window._adminKit (api, afetch, PBASE, esc, money, dlg helpers, ensureJsPdf). All
 * buttons go through data-act (the panel CSP blocks inline handlers).
 */
(function () {
  'use strict';

  function K(){ return window._adminKit; }
  function esc(s){ return K().esc(s); }
  function money(n){ var v = Number(n) || 0; return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function num(v){ var n = parseFloat(v); return isNaN(n) ? 0 : n; }
  function r2(n){ return Math.round((Number(n) || 0) * 100) / 100; }
  function today(){ return new Date().toISOString().slice(0, 10); }
  function yearStart(){ return today().slice(0, 4) + '-01-01'; }
  function uid(){ return 'l' + Math.random().toString(36).slice(2, 9); }

  // Narrative sections (data-driven). research:true fields let the AI use web search.
  var SECTIONS = [
    { id: 'exec',       title: 'Executive summary',        guidance: 'A tight one or two paragraph overview a lender or partner can read first: what Proctor Solutions / Nation Pathways is, who it serves, the traction, the ask, and why now.' },
    { id: 'company',    title: 'Company overview',          guidance: 'The business itself: legal entity (Proctor Solutions), the Nation Pathways brand, mission, where it operates, and a short history / current stage.' },
    { id: 'problem',    title: 'Problem & opportunity',     guidance: 'The housing-administration pain First Nations face today (manual processes, disconnected tools, reporting burden) and why a purpose-built, OCAP-respecting SaaS is the opportunity.' },
    { id: 'solution',   title: 'Product & services',        guidance: 'The platform and what it does: applications & waitlist, inventory & tenancy, maintenance / work orders, contractors & RFQ, finance, inspections, capital projects, the AI assistant, plus onboarding and consulting services. Note the module-licensing model.' },
    { id: 'market',     title: 'Market analysis',           guidance: 'The addressable market: the number of First Nations / Indigenous housing authorities in Canada, relevant funding programs (ISC, CMHC), trends in Indigenous data sovereignty, and realistic reachable segments.', research: true },
    { id: 'competition',title: 'Competitive landscape',     guidance: 'Alternatives nations use today (spreadsheets, generic property-management software, paper) and any comparable providers, and how a First-Nations-specific, database-per-nation, OCAP-respecting platform differentiates.', research: true },
    { id: 'gtm',        title: 'Marketing & sales strategy',guidance: 'How nations are reached and won: referrals and word of mouth between nations, the reseller channel, conferences, pilots, and the flat per-home pricing as a sales lever.' },
    { id: 'operations', title: 'Operations plan',           guidance: 'How the service is delivered and supported: hosting (Supabase / Cloudflare), per-nation provisioning, onboarding, support, the control-plane admin, and data residency / OCAP commitments.' },
    { id: 'team',       title: 'Management & team',          guidance: 'Who runs the business, relevant background, and the key hires planned as the nation count grows (onboarding / support capacity).' },
    { id: 'risks',      title: 'Risks & mitigations',        guidance: 'The main risks (customer concentration, funding-cycle dependence, key-person, platform/vendor, data security) and how each is mitigated.' },
    { id: 'funding',    title: 'Funding request & use of funds', guidance: 'If raising or borrowing: the amount, the use of funds (hires, product, runway), and the expected return / repayment basis. If self-funded, state that and the reinvestment plan.' },
    { id: 'milestones', title: 'Milestones & roadmap',       guidance: 'Dated milestones already hit and the next 12-24 months: nation count targets, module releases, revenue milestones, and key hires.' }
  ];

  var S = { loaded: false, planId: null, data: null, view: 'narrative', owner: null,
            accounts: [], entries: [], bvaFrom: yearStart(), bvaTo: today(), dirty: false };

  function blankData(){
    return { profile: { legalName: '', tagline: '', preparedFor: '', date: today(), website: '' },
             sections: {}, citations: {}, notes: { assumptions: '' },
             fin: { startingCash: 0, revenue: [], expenses: [] } };
  }

  // ---- Styles ----------------------------------------------------------------
  function ensureStyle(){
    if (document.getElementById('bp-style')) return;
    var s = document.createElement('style'); s.id = 'bp-style';
    s.textContent =
      '#bp-root .bp-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:16px 0 4px;border-bottom:1px solid var(--line);padding-bottom:10px}'
    + '#bp-root .bp-tab{border:1px solid var(--hair);background:var(--surface);border-radius:999px;padding:7px 15px;font:inherit;font-size:13px;font-weight:700;cursor:pointer;color:var(--muted)}'
    + '#bp-root .bp-tab.on{background:var(--accent);border-color:var(--accent);color:var(--on-accent,#fff)}'
    + '#bp-root .bp-sec{border:1px solid var(--line);border-radius:12px;background:var(--surface);box-shadow:var(--shadow,0 1px 2px rgba(0,0,0,.04));margin-top:14px;overflow:hidden}'
    + '#bp-root .bp-sec-h{padding:12px 16px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap}'
    + '#bp-root .bp-sec-h h3{margin:0;font-size:15px;font-weight:800}'
    + '#bp-root .bp-sec-h .g{margin:3px 0 0;font-size:12px;color:var(--muted);max-width:60ch;line-height:1.5}'
    + '#bp-root .bp-sec-bd{padding:14px 16px}'
    + '#bp-root textarea{width:100%;box-sizing:border-box;min-height:120px;resize:vertical;padding:11px 13px;border:1px solid var(--hair);border-radius:10px;font-family:inherit;font-size:14px;line-height:1.55;background:var(--surface);color:var(--ink)}'
    + '#bp-root input[type=text],#bp-root input[type=number],#bp-root input[type=date],#bp-root select{box-sizing:border-box;padding:9px 11px;border:1px solid var(--hair);border-radius:9px;font-family:inherit;font-size:14px;background:var(--surface);color:var(--ink)}'
    + '#bp-root .bp-ai{background:var(--accent-light,#ecf3f0);color:var(--accent,#2E5E4E);border:1px solid var(--accent,#2E5E4E);border-radius:999px;padding:6px 13px;font:inherit;font-size:12px;font-weight:700;cursor:pointer;white-space:nowrap}'
    + '#bp-root .bp-ai:disabled{opacity:.6;cursor:default}'
    + '#bp-root .bp-badge{display:inline-block;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;padding:2px 8px;border-radius:999px;background:#fef9c3;color:#854d0e;margin-left:8px}'
    + '#bp-root .bp-cites{margin:8px 0 0;font-size:11px;color:var(--muted);line-height:1.6}'
    + '#bp-root .bp-cites a{color:#1d4ed8}'
    + '#bp-root .bp-grid{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}'
    + '#bp-root .bp-grid4{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:14px}'
    + '@media(max-width:720px){#bp-root .bp-grid,#bp-root .bp-grid4{grid-template-columns:1fr}}'
    + '#bp-root label.fl{display:block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--muted);margin:12px 0 4px}'
    + '#bp-root .bp-kpi{border:1px solid var(--line);border-radius:11px;padding:12px 14px;background:var(--bg)}'
    + '#bp-root .bp-kpi .l{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted)}'
    + '#bp-root .bp-kpi .v{font-size:20px;font-weight:800;margin-top:3px;font-family:var(--serif,Georgia,serif);font-variant-numeric:tabular-nums}'
    + '#bp-root .bp-kpi .m{font-size:11px;color:var(--muted);margin-top:2px}'
    + '#bp-root table{width:100%;border-collapse:collapse;font-size:13px;margin-top:4px}'
    + '#bp-root thead th{text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);padding:9px 12px;border-bottom:1px solid var(--line);white-space:nowrap}'
    + '#bp-root tbody td{padding:8px 12px;border-bottom:1px solid var(--hair);vertical-align:middle}'
    + '#bp-root .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}'
    + '#bp-root .tot td{font-weight:800;border-top:2px solid var(--line);background:var(--bg)}'
    + '#bp-root .pos{color:var(--ok,#15803d)}#bp-root .neg{color:var(--danger,#b91c1c)}'
    + '#bp-root .bp-line{display:grid;grid-template-columns:1.4fr 120px 90px 1.2fr 30px;gap:8px;align-items:center;margin-top:8px}'
    + '@media(max-width:720px){#bp-root .bp-line{grid-template-columns:1fr 1fr}}'
    + '#bp-root .bp-line input,#bp-root .bp-line select{margin:0;width:100%}'
    + '#bp-root .bp-rm{background:none;border:1px solid var(--hair);border-radius:8px;cursor:pointer;color:var(--danger,#b91c1c);font-size:16px;line-height:1;padding:7px 0}'
    + '#bp-root .bp-th{display:grid;grid-template-columns:1.4fr 120px 90px 1.2fr 30px;gap:8px;margin-top:12px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--muted)}'
    + '@media(max-width:720px){#bp-root .bp-th{display:none}}'
    + '#bp-root .bp-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:14px 0}'
    + '#bp-root .bp-bar .sp{flex:1 1 auto}'
    + '#bp-root .note{font-size:12px;color:var(--muted);line-height:1.5;margin:10px 2px 0}'
    + '#bp-root .warn{background:#fffbeb;border:1px solid #fde68a;color:#7a5c00;border-radius:10px;padding:12px 14px;font-size:12.5px;line-height:1.5;margin-top:14px}'
    + '#bp-root .bp-save{position:sticky;bottom:0;background:var(--surface);border-top:1px solid var(--line);padding:10px 2px;display:flex;align-items:center;gap:10px;margin-top:16px}'
    + '#bp-root .bp-save .msg{font-size:12px;color:var(--muted)}';
    document.head.appendChild(s);
  }

  // ---- Load ------------------------------------------------------------------
  async function load(force){
    if (S.loaded && !force) return;
    // Plan doc (most recent).
    var pr = await K().api('GET', '/ps_business_plan?order=updated_at.desc&limit=1');
    var rows = pr.ok ? (await pr.json()) : [];
    if (rows.length){ S.planId = rows[0].id; S.data = Object.assign(blankData(), rows[0].data || {}); if (!S.data.fin) S.data.fin = blankData().fin; if (!S.data.sections) S.data.sections = {}; if (!S.data.citations) S.data.citations = {}; if (!S.data.profile) S.data.profile = blankData().profile; if (!S.data.notes) S.data.notes = { assumptions: '' }; }
    else { S.planId = null; S.data = blankData(); }
    // Ledger accounts + entries (for GL linking + budget vs actual).
    try {
      var ar = await K().api('GET', '/ps_gl_accounts?order=type.asc,sort.asc,code.asc');
      S.accounts = ar.ok ? (await ar.json()) : [];
      var er = await K().api('GET', '/ps_journal_entries?select=entry_date,void,lines:ps_journal_lines(account_code,debit,credit)&order=entry_date.desc');
      S.entries = er.ok ? (await er.json()) : [];
    } catch (e){ S.accounts = []; S.entries = []; }
    // Prefill the legal name from the Business profile owner if blank.
    try {
      if (!S.data.profile.legalName){
        var orow = await K().api('GET', '/platform_owner?limit=1');
        var od = orow.ok ? (await orow.json()) : [];
        if (od.length){ S.owner = od[0]; S.data.profile.legalName = od[0].legal_name || od[0].name || ''; S.data.profile.website = S.data.profile.website || od[0].website || ''; }
      }
    } catch (e){}
    S.loaded = true;
  }

  function acctName(code){ for (var i = 0; i < S.accounts.length; i++){ if (S.accounts[i].code === code) return S.accounts[i].name; } return ''; }
  function incomeAccounts(){ return S.accounts.filter(function(a){ return a.type === 'income' && !a.archived; }); }
  function expenseAccounts(){ return S.accounts.filter(function(a){ return a.type === 'expense' && !a.archived; }); }

  // Ledger actuals for a code over [from,to] (income = credit-normal, expense = debit-normal).
  function actualFor(code, from, to){
    var net = 0;
    S.entries.forEach(function(e){
      if (e.void) return;
      if (from && e.entry_date < from) return;
      if (to && e.entry_date > to) return;
      (e.lines || []).forEach(function(l){ if (l.account_code === code) net += num(l.debit) - num(l.credit); });
    });
    return net;
  }

  // ---- Projection math -------------------------------------------------------
  // Year k monthly = year1Monthly * (1+growth)^(k-1); annual = monthly * 12.
  function lineAnnual(line, year){ var g = num(line.growthPct) / 100; return r2(num(line.year1Monthly) * Math.pow(1 + g, year - 1) * 12); }
  function projection(){
    var years = [1, 2, 3];
    var rev = {}, exp = {}, revTot = {}, expTot = {}, net = {};
    years.forEach(function(y){ revTot[y] = 0; expTot[y] = 0; });
    (S.data.fin.revenue || []).forEach(function(l){ rev[l.id] = {}; years.forEach(function(y){ var v = lineAnnual(l, y); rev[l.id][y] = v; revTot[y] += v; }); });
    (S.data.fin.expenses || []).forEach(function(l){ exp[l.id] = {}; years.forEach(function(y){ var v = lineAnnual(l, y); exp[l.id][y] = v; expTot[y] += v; }); });
    years.forEach(function(y){ net[y] = r2(revTot[y] - expTot[y]); });
    return { years: years, rev: rev, exp: exp, revTot: revTot, expTot: expTot, net: net };
  }
  // Monthly cash flow across 36 months -> yearly summary + lowest closing balance.
  function cashflow(){
    var open = num(S.data.fin.startingCash), low = open, lowMonth = 0, cash = open;
    var yr = { 1: { open: open, inflow: 0, outflow: 0 }, 2: {}, 3: {} };
    var revLines = S.data.fin.revenue || [], expLines = S.data.fin.expenses || [];
    for (var m = 1; m <= 36; m++){
      var y = Math.ceil(m / 12);
      var inflow = 0, outflow = 0;
      revLines.forEach(function(l){ inflow += num(l.year1Monthly) * Math.pow(1 + num(l.growthPct) / 100, y - 1); });
      expLines.forEach(function(l){ outflow += num(l.year1Monthly) * Math.pow(1 + num(l.growthPct) / 100, y - 1); });
      if (!yr[y].open && yr[y].open !== 0) yr[y].open = cash;
      if (yr[y].inflow == null) yr[y].inflow = 0; if (yr[y].outflow == null) yr[y].outflow = 0;
      yr[y].inflow += inflow; yr[y].outflow += outflow;
      cash = cash + inflow - outflow;
      if (cash < low){ low = cash; lowMonth = m; }
      yr[y].close = cash;
    }
    [1, 2, 3].forEach(function(y){ yr[y].inflow = r2(yr[y].inflow); yr[y].outflow = r2(yr[y].outflow); yr[y].open = r2(yr[y].open); yr[y].close = r2(yr[y].close); yr[y].net = r2(yr[y].inflow - yr[y].outflow); });
    return { yr: yr, low: r2(low), lowMonth: lowMonth };
  }

  // ---- Render ----------------------------------------------------------------
  var TABS = [['narrative', 'Narrative'], ['financials', 'Financial plan'], ['bva', 'Budget vs actual'], ['export', 'Export']];
  window.renderBusinessPlan = async function(force){
    ensureStyle();
    var root = document.getElementById('bp-root'); if (!root) return;
    try { await load(force); }
    catch (e){ root.innerHTML = '<div class="warn">Could not load the business plan. If this is the first run, apply <code>supabase/platform/business_plan.sql</code> (and <code>bookkeeping.sql</code>) in the platform SQL Editor, then refresh. <span style="color:var(--muted)">(' + esc(String(e && e.message || e)) + ')</span></div>'; return; }
    var tabs = '<div class="bp-tabs">' + TABS.map(function(t){ return '<button type="button" class="bp-tab' + (S.view === t[0] ? ' on' : '') + '" data-act="bp-tab" data-tab="' + t[0] + '">' + esc(t[1]) + '</button>'; }).join('') + '</div>';
    var body;
    if (S.view === 'narrative') body = viewNarrative();
    else if (S.view === 'financials') body = viewFinancials();
    else if (S.view === 'bva') body = viewBva();
    else body = viewExport();
    root.innerHTML = tabs + body + saveBar();
    wire();
  };
  function go(view){ S.view = view; window.renderBusinessPlan(); try { window.scrollTo(0, 0); } catch(e){} }
  function saveBar(){
    return '<div class="bp-save"><button class="btn" type="button" data-act="bp-save">Save plan</button>'
      + '<span class="msg" id="bp-save-msg">' + (S.planId ? 'Saved plan loaded.' : 'New plan - not saved yet.') + '</span></div>';
  }

  function viewNarrative(){
    var p = S.data.profile;
    var h = '<div class="bp-sec"><div class="bp-sec-h"><div><h3>Plan details</h3></div></div><div class="bp-sec-bd"><div class="bp-grid">'
      + '<div><label class="fl">Legal / business name</label><input type="text" id="bp-p-legalName" value="' + esc(p.legalName || '') + '" style="width:100%"/></div>'
      + '<div><label class="fl">Tagline</label><input type="text" id="bp-p-tagline" value="' + esc(p.tagline || '') + '" style="width:100%"/></div>'
      + '<div><label class="fl">Prepared for</label><input type="text" id="bp-p-preparedFor" placeholder="e.g. BDC / investor / board" value="' + esc(p.preparedFor || '') + '" style="width:100%"/></div>'
      + '<div><label class="fl">Date</label><input type="date" id="bp-p-date" value="' + esc(p.date || today()) + '" style="width:100%"/></div>'
      + '</div></div></div>';
    SECTIONS.forEach(function(sec){
      var val = S.data.sections[sec.id] || '';
      var cites = (S.data.citations && S.data.citations[sec.id]) || [];
      h += '<div class="bp-sec"><div class="bp-sec-h"><div><h3>' + esc(sec.title) + (sec.research ? '<span class="bp-badge">AI can research</span>' : '') + '</h3><p class="g">' + esc(sec.guidance) + '</p></div>'
        + '<button class="bp-ai" type="button" data-act="bp-ai" data-sec="' + sec.id + '">&#10022; Draft with AI</button></div>'
        + '<div class="bp-sec-bd"><textarea id="bp-s-' + sec.id + '" data-sec="' + sec.id + '" placeholder="Write this section, or let AI draft it from the guidance above.">' + esc(val) + '</textarea>'
        + (cites.length ? '<div class="bp-cites" id="bp-c-' + sec.id + '">Sources: ' + cites.map(function(c){ return '<a href="' + esc(c.url) + '" target="_blank" rel="noopener">' + esc(c.title || c.url) + '</a>'; }).join(' &middot; ') + '</div>' : '<div class="bp-cites" id="bp-c-' + sec.id + '"></div>')
        + '</div></div>';
    });
    return h;
  }

  function lineRows(kind){
    var lines = (kind === 'rev' ? S.data.fin.revenue : S.data.fin.expenses) || [];
    var opts = (kind === 'rev' ? incomeAccounts() : expenseAccounts());
    var optHtml = function(sel){ return '<option value="">(not linked)</option>' + opts.map(function(a){ return '<option value="' + esc(a.code) + '"' + (a.code === sel ? ' selected' : '') + '>' + esc(a.code + ' ' + a.name) + '</option>'; }).join(''); };
    var h = '<div class="bp-th"><div>Line</div><div>Year-1 $/month</div><div>Growth %/yr</div><div>Linked GL account</div><div></div></div>';
    if (!lines.length) h += '<p class="note">No ' + (kind === 'rev' ? 'revenue' : 'expense') + ' lines yet.</p>';
    lines.forEach(function(l){
      h += '<div class="bp-line" data-kind="' + kind + '" data-id="' + esc(l.id) + '">'
        + '<input type="text" class="bl-name" value="' + esc(l.name || '') + '" placeholder="' + (kind === 'rev' ? 'e.g. Subscriptions' : 'e.g. Hosting') + '"/>'
        + '<input type="number" step="0.01" class="bl-amt num" value="' + esc(l.year1Monthly || '') + '" placeholder="0.00"/>'
        + '<input type="number" step="1" class="bl-grow num" value="' + esc(l.growthPct || '') + '" placeholder="0"/>'
        + '<select class="bl-code">' + optHtml(l.code || '') + '</select>'
        + '<button class="bp-rm" type="button" data-act="bp-line-rm" data-kind="' + kind + '" data-id="' + esc(l.id) + '" title="Remove">&times;</button>'
        + '</div>';
    });
    h += '<button class="btn sm ghost" type="button" data-act="bp-line-add" data-kind="' + kind + '" style="margin-top:10px">+ Add ' + (kind === 'rev' ? 'revenue' : 'expense') + ' line</button>';
    return h;
  }

  function viewFinancials(){
    var pj = projection(), cf = cashflow();
    var h = '<div class="bp-sec"><div class="bp-sec-h"><div><h3>Assumptions</h3><p class="g">Enter each revenue and expense as a Year-1 monthly amount with an annual growth rate. Link a line to a ledger account to track it on Budget vs actual.</p></div></div><div class="bp-sec-bd">'
      + '<label class="fl">Starting cash on hand</label><input type="number" step="0.01" id="bp-f-cash" value="' + esc(S.data.fin.startingCash || '') + '" placeholder="0.00" style="max-width:220px"/>'
      + '<h4 style="margin:18px 0 0;font-size:13px">Revenue</h4>' + lineRows('rev')
      + '<h4 style="margin:22px 0 0;font-size:13px">Expenses</h4>' + lineRows('exp')
      + '<label class="fl" style="margin-top:18px">Assumptions notes <button class="bp-ai" type="button" data-act="bp-ai" data-sec="notes.assumptions" style="margin-left:6px">&#10022; Draft with AI</button></label>'
      + '<textarea id="bp-n-assumptions" placeholder="Explain the basis for these numbers (pricing, expected nation count, hiring plan, seasonality).">' + esc((S.data.notes && S.data.notes.assumptions) || '') + '</textarea>'
      + '</div></div>';

    // Projection table
    h += '<div class="bp-sec"><div class="bp-sec-h"><div><h3>3-year projection</h3></div></div><div class="bp-sec-bd" style="overflow-x:auto">'
      + '<table><thead><tr><th>Line</th><th class="num">Year 1</th><th class="num">Year 2</th><th class="num">Year 3</th></tr></thead><tbody>';
    (S.data.fin.revenue || []).forEach(function(l){ h += '<tr><td>' + esc(l.name || '(revenue)') + '</td>' + [1, 2, 3].map(function(y){ return '<td class="num">' + money(pj.rev[l.id][y]) + '</td>'; }).join('') + '</tr>'; });
    h += '<tr class="tot"><td>Total revenue</td>' + [1, 2, 3].map(function(y){ return '<td class="num">' + money(pj.revTot[y]) + '</td>'; }).join('') + '</tr>';
    (S.data.fin.expenses || []).forEach(function(l){ h += '<tr><td>' + esc(l.name || '(expense)') + '</td>' + [1, 2, 3].map(function(y){ return '<td class="num">' + money(pj.exp[l.id][y]) + '</td>'; }).join('') + '</tr>'; });
    h += '<tr class="tot"><td>Total expenses</td>' + [1, 2, 3].map(function(y){ return '<td class="num">' + money(pj.expTot[y]) + '</td>'; }).join('') + '</tr>';
    h += '<tr class="tot"><td>Net income</td>' + [1, 2, 3].map(function(y){ return '<td class="num ' + (pj.net[y] >= 0 ? 'pos' : 'neg') + '">' + money(pj.net[y]) + '</td>'; }).join('') + '</tr>';
    h += '</tbody></table></div></div>';

    // Cash flow
    h += '<div class="bp-sec"><div class="bp-sec-h"><div><h3>Cash-flow forecast</h3></div></div><div class="bp-sec-bd" style="overflow-x:auto">'
      + '<table><thead><tr><th>&nbsp;</th><th class="num">Year 1</th><th class="num">Year 2</th><th class="num">Year 3</th></tr></thead><tbody>'
      + '<tr><td>Opening cash</td>' + [1, 2, 3].map(function(y){ return '<td class="num">' + money(cf.yr[y].open) + '</td>'; }).join('') + '</tr>'
      + '<tr><td>Cash in</td>' + [1, 2, 3].map(function(y){ return '<td class="num">' + money(cf.yr[y].inflow) + '</td>'; }).join('') + '</tr>'
      + '<tr><td>Cash out</td>' + [1, 2, 3].map(function(y){ return '<td class="num">' + money(cf.yr[y].outflow) + '</td>'; }).join('') + '</tr>'
      + '<tr><td>Net cash flow</td>' + [1, 2, 3].map(function(y){ return '<td class="num ' + (cf.yr[y].net >= 0 ? 'pos' : 'neg') + '">' + money(cf.yr[y].net) + '</td>'; }).join('') + '</tr>'
      + '<tr class="tot"><td>Closing cash</td>' + [1, 2, 3].map(function(y){ return '<td class="num ' + (cf.yr[y].close >= 0 ? 'pos' : 'neg') + '">' + money(cf.yr[y].close) + '</td>'; }).join('') + '</tr>'
      + '</tbody></table>'
      + (cf.low < 0 ? '<div class="warn">Projected cash goes negative (low point ' + money(cf.low) + ' in month ' + cf.lowMonth + '). The plan needs more starting cash, financing, or lower early spend.</div>'
                     : '<p class="note">Lowest projected cash balance: ' + money(cf.low) + (cf.lowMonth ? ' (month ' + cf.lowMonth + ')' : '') + '.</p>')
      + '</div></div>';
    return h;
  }

  function viewBva(){
    var from = S.bvaFrom, to = S.bvaTo;
    // Months in the period (for pro-rating the plan's Year-1 monthly figure).
    var months = monthsBetween(from, to);
    function block(kind){
      var lines = (kind === 'rev' ? S.data.fin.revenue : S.data.fin.expenses) || [];
      var sign = kind === 'rev' ? 1 : 1; // income net is negative; flip below
      var rows = '', budTot = 0, actTot = 0;
      var usedCodes = {};
      lines.forEach(function(l){
        if (!l.code) return;
        usedCodes[l.code] = true;
        var budget = r2(num(l.year1Monthly) * months);
        var raw = actualFor(l.code, from, to);
        var actual = kind === 'rev' ? r2(-raw) : r2(raw); // income credit-normal -> positive
        var varr = r2(actual - budget);
        budTot += budget; actTot += actual;
        rows += '<tr><td>' + esc(l.name || acctName(l.code)) + ' <span style="color:var(--muted)">' + esc(l.code) + '</span></td><td class="num">' + money(budget) + '</td><td class="num">' + money(actual) + '</td><td class="num ' + ((kind === 'rev' ? varr >= 0 : varr <= 0) ? 'pos' : 'neg') + '">' + money(varr) + '</td></tr>';
      });
      // Actuals on accounts with no plan line.
      (kind === 'rev' ? incomeAccounts() : expenseAccounts()).forEach(function(a){
        if (usedCodes[a.code]) return;
        var raw = actualFor(a.code, from, to); var actual = kind === 'rev' ? r2(-raw) : r2(raw);
        if (Math.abs(actual) < 0.005) return;
        actTot += actual;
        rows += '<tr><td>' + esc(a.name) + ' <span style="color:var(--muted)">' + esc(a.code) + ' &middot; not budgeted</span></td><td class="num">&mdash;</td><td class="num">' + money(actual) + '</td><td class="num">&mdash;</td></tr>';
      });
      var varT = r2(actTot - budTot);
      return { rows: rows || '<tr><td colspan="4" style="color:var(--muted);text-align:center;padding:18px">No linked lines. Link a GL account to a line on the Financial plan tab.</td></tr>', budTot: r2(budTot), actTot: r2(actTot), varT: varT };
    }
    var rev = block('rev'), exp = block('exp');
    var h = '<div class="bp-bar"><span style="font-weight:700">Budget vs actual</span><span class="sp"></span>'
      + '<label style="font-size:11px;font-weight:700;color:var(--muted)">From</label><input type="date" data-act="bp-bva-from" value="' + esc(from) + '"/>'
      + '<label style="font-size:11px;font-weight:700;color:var(--muted)">To</label><input type="date" data-act="bp-bva-to" value="' + esc(to) + '"/></div>'
      + '<p class="note" style="margin-top:0">Budget is each linked line\'s Year-1 monthly figure x ' + months + ' month' + (months === 1 ? '' : 's') + ' in the period. Actuals come from the bookkeeping ledger.</p>';
    function tbl(title, b, kind){
      return '<div class="bp-sec"><div class="bp-sec-h"><div><h3>' + esc(title) + '</h3></div></div><div class="bp-sec-bd" style="overflow-x:auto">'
        + '<table><thead><tr><th>Line</th><th class="num">Budget</th><th class="num">Actual</th><th class="num">Variance</th></tr></thead><tbody>'
        + b.rows
        + '<tr class="tot"><td>Total</td><td class="num">' + money(b.budTot) + '</td><td class="num">' + money(b.actTot) + '</td><td class="num ' + ((kind === 'rev' ? b.varT >= 0 : b.varT <= 0) ? 'pos' : 'neg') + '">' + money(b.varT) + '</td></tr>'
        + '</tbody></table></div></div>';
    }
    h += tbl('Revenue', rev, 'rev') + tbl('Expenses', exp, 'exp');
    var netBud = r2(rev.budTot - exp.budTot), netAct = r2(rev.actTot - exp.actTot);
    h += '<div class="bp-grid4">'
      + '<div class="bp-kpi"><div class="l">Net - budget</div><div class="v">' + money(netBud) + '</div></div>'
      + '<div class="bp-kpi"><div class="l">Net - actual</div><div class="v">' + money(netAct) + '</div></div>'
      + '<div class="bp-kpi"><div class="l">Variance</div><div class="v ' + (netAct - netBud >= 0 ? 'pos' : 'neg') + '">' + money(r2(netAct - netBud)) + '</div></div>'
      + '<div class="bp-kpi"><div class="l">Period</div><div class="v" style="font-size:14px">' + esc(from) + '<br>' + esc(to) + '</div></div>'
      + '</div>';
    if (!S.accounts.length) h += '<div class="warn">No bookkeeping ledger found. Apply <code>bookkeeping.sql</code> and post some entries to see actuals here.</div>';
    return h;
  }

  function viewExport(){
    return '<div class="bp-sec"><div class="bp-sec-h"><div><h3>Export for third parties</h3><p class="g">Generate a presentable document from everything in this plan - the narrative, the 3-year projection, the cash-flow forecast, and the latest budget-vs-actual.</p></div></div>'
      + '<div class="bp-sec-bd"><div class="bp-bar" style="margin-top:0">'
      + '<button class="btn" type="button" data-act="bp-export-pdf">&#128196; Download PDF</button>'
      + '<button class="btn ghost" type="button" data-act="bp-export-pptx">&#128202; Download PowerPoint</button>'
      + '</div><p class="note" style="margin-top:0">Save the plan first so the export matches what you see. The PowerPoint is a slide-per-section deck for presenting; the PDF is the full written plan.</p></div></div>';
  }

  function monthsBetween(from, to){
    if (!from || !to) return 12;
    var a = new Date(from + 'T00:00:00Z'), b = new Date(to + 'T00:00:00Z');
    var m = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth()) + 1;
    return Math.max(1, m);
  }

  // ---- Collect form state into S.data (before save / export) -----------------
  function collectDom(){
    var root = document.getElementById('bp-root'); if (!root) return;
    if (S.view === 'narrative'){
      ['legalName', 'tagline', 'preparedFor', 'date'].forEach(function(k){ var el = document.getElementById('bp-p-' + k); if (el) S.data.profile[k] = el.value; });
      SECTIONS.forEach(function(sec){ var el = document.getElementById('bp-s-' + sec.id); if (el) S.data.sections[sec.id] = el.value; });
    } else if (S.view === 'financials'){
      var c = document.getElementById('bp-f-cash'); if (c) S.data.fin.startingCash = num(c.value);
      var n = document.getElementById('bp-n-assumptions'); if (n){ S.data.notes = S.data.notes || {}; S.data.notes.assumptions = n.value; }
      ['rev', 'exp'].forEach(function(kind){
        var arr = kind === 'rev' ? S.data.fin.revenue : S.data.fin.expenses;
        Array.prototype.forEach.call(root.querySelectorAll('.bp-line[data-kind="' + kind + '"]'), function(row){
          var id = row.getAttribute('data-id');
          var l = null; for (var i = 0; i < arr.length; i++){ if (arr[i].id === id){ l = arr[i]; break; } }
          if (!l) return;
          l.name = row.querySelector('.bl-name').value;
          l.year1Monthly = num(row.querySelector('.bl-amt').value);
          l.growthPct = num(row.querySelector('.bl-grow').value);
          l.code = row.querySelector('.bl-code').value;
        });
      });
    }
  }

  // ---- Save ------------------------------------------------------------------
  async function save(){
    collectDom();
    var msg = document.getElementById('bp-save-msg');
    var body = { title: 'Business plan', data: S.data, updated_by: K().jwtEmail() };
    var r;
    if (S.planId) r = await K().api('PATCH', '/ps_business_plan?id=eq.' + encodeURIComponent(S.planId), body, 'return=representation');
    else r = await K().api('POST', '/ps_business_plan', body, 'return=representation');
    if (!r.ok){ if (msg){ msg.textContent = 'Save failed (' + r.status + ').'; msg.style.color = 'var(--danger)'; } return false; }
    var saved = (await r.json())[0]; if (saved) S.planId = saved.id;
    if (msg){ msg.textContent = 'Saved ' + new Date().toLocaleTimeString() + '.'; msg.style.color = 'var(--ok)'; }
    return true;
  }

  // ---- AI assist -------------------------------------------------------------
  function sectionMeta(secId){
    if (secId === 'notes.assumptions') return { title: 'Financial assumptions notes', guidance: 'Explain the basis for the revenue and expense assumptions: pricing, expected nation count over 3 years, hiring plan, and any seasonality. Keep it factual and tied to the numbers entered.', research: false };
    for (var i = 0; i < SECTIONS.length; i++){ if (SECTIONS[i].id === secId) return SECTIONS[i]; }
    return null;
  }
  function planContextText(){
    var out = [];
    var p = S.data.profile;
    if (p.legalName) out.push('Business: ' + p.legalName);
    if (p.tagline) out.push('Tagline: ' + p.tagline);
    SECTIONS.forEach(function(sec){ var v = S.data.sections[sec.id]; if (v && v.trim()) out.push(sec.title + ': ' + v.trim().slice(0, 600)); });
    return out.join('\n').slice(0, 7000);
  }
  function financialsText(){
    var pj = projection(), cf = cashflow();
    var lines = ['Starting cash: ' + money(S.data.fin.startingCash)];
    lines.push('Projected revenue (Y1/Y2/Y3): ' + money(pj.revTot[1]) + ' / ' + money(pj.revTot[2]) + ' / ' + money(pj.revTot[3]));
    lines.push('Projected expenses (Y1/Y2/Y3): ' + money(pj.expTot[1]) + ' / ' + money(pj.expTot[2]) + ' / ' + money(pj.expTot[3]));
    lines.push('Projected net income (Y1/Y2/Y3): ' + money(pj.net[1]) + ' / ' + money(pj.net[2]) + ' / ' + money(pj.net[3]));
    lines.push('Projected closing cash (Y1/Y2/Y3): ' + money(cf.yr[1].close) + ' / ' + money(cf.yr[2].close) + ' / ' + money(cf.yr[3].close));
    (S.data.fin.revenue || []).forEach(function(l){ if (l.name) lines.push('Revenue line: ' + l.name + ' ~' + money(l.year1Monthly) + '/mo, ' + num(l.growthPct) + '%/yr'); });
    (S.data.fin.expenses || []).forEach(function(l){ if (l.name) lines.push('Expense line: ' + l.name + ' ~' + money(l.year1Monthly) + '/mo, ' + num(l.growthPct) + '%/yr'); });
    return lines.join('\n').slice(0, 5000);
  }
  async function aiDraft(secId, btn){
    var meta = sectionMeta(secId); if (!meta) return;
    collectDom();
    var instruction = '';
    try { instruction = await K().dlgPrompt('Add any specifics to steer the draft (optional):', { title: 'Draft "' + meta.title + '" with AI', okText: 'Draft', placeholder: 'e.g. emphasize the reseller channel; we have 6 nations live', cancel: true }); }
    catch (e){ instruction = ''; }
    if (instruction === null) return; // cancelled
    if (btn){ btn.disabled = true; btn._t = btn.textContent; btn.textContent = meta.research ? 'Researching...' : 'Drafting...'; }
    try {
      var r = await K().afetch(K().PBASE + '/functions/v1/platform-plan-assist', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ field: secId, label: meta.title, guidance: meta.guidance, instruction: instruction || '', research: !!meta.research, planContext: planContextText(), financials: financialsText() })
      });
      var d = {}; try { d = await r.json(); } catch (e){}
      if (!r.ok || !d.text){ await K().dlgAlert((d && d.error) || 'The drafting assistant could not complete. Please try again.', { title: 'AI draft' }); return; }
      var ta = document.getElementById(secId === 'notes.assumptions' ? 'bp-n-assumptions' : 'bp-s-' + secId);
      if (ta){ ta.value = d.text; }
      if (secId === 'notes.assumptions'){ S.data.notes = S.data.notes || {}; S.data.notes.assumptions = d.text; }
      else { S.data.sections[secId] = d.text; }
      S.data.citations = S.data.citations || {};
      S.data.citations[secId] = Array.isArray(d.citations) ? d.citations : [];
      var cel = document.getElementById('bp-c-' + secId);
      if (cel){ cel.innerHTML = (d.citations && d.citations.length) ? 'Sources: ' + d.citations.map(function(c){ return '<a href="' + esc(c.url) + '" target="_blank" rel="noopener">' + esc(c.title || c.url) + '</a>'; }).join(' &middot; ') : ''; }
    } catch (e){ await K().dlgAlert('Could not reach the drafting assistant: ' + String(e && e.message || e), { title: 'AI draft' }); }
    finally { if (btn){ btn.disabled = false; btn.textContent = btn._t || '✦ Draft with AI'; } }
  }

  // ---- Export: PDF (jsPDF) ----------------------------------------------------
  function exportPdf(){
    collectDom();
    K().ensureJsPdf(function(){
      var doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'letter' });
      var W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
      var M = 54, y = M, line = 15;
      function ensure(h){ if (y + h > H - M){ doc.addPage(); y = M; } }
      function heading(t){ ensure(30); doc.setFont('helvetica', 'bold'); doc.setFontSize(14); doc.text(t, M, y); y += 20; doc.setFont('helvetica', 'normal'); doc.setFontSize(10.5); }
      function para(t){ if (!t) return; var lines = doc.splitTextToSize(String(t), W - 2 * M); for (var i = 0; i < lines.length; i++){ ensure(line); doc.text(lines[i], M, y); y += line; } y += 6; }
      function row(cells, widths, bold){ ensure(line + 2); doc.setFont('helvetica', bold ? 'bold' : 'normal'); var x = M; for (var i = 0; i < cells.length; i++){ var al = i === 0 ? 'left' : 'right'; doc.text(String(cells[i]), al === 'left' ? x : x + widths[i], y, { align: al }); x += widths[i]; } doc.setFont('helvetica', 'normal'); y += line; }
      // Title
      var p = S.data.profile;
      doc.setFont('helvetica', 'bold'); doc.setFontSize(24); doc.text('Business Plan', M, y + 10); y += 40;
      doc.setFontSize(15); doc.text(String(p.legalName || 'Proctor Solutions'), M, y); y += 22;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(11);
      if (p.tagline) { doc.text(String(p.tagline), M, y); y += 16; }
      if (p.preparedFor) { doc.text('Prepared for: ' + p.preparedFor, M, y); y += 16; }
      doc.text('Date: ' + (p.date || today()), M, y); y += 28;
      // Narrative
      SECTIONS.forEach(function(sec){ var v = S.data.sections[sec.id]; if (!v || !v.trim()) return; heading(sec.title); para(v); var c = S.data.citations && S.data.citations[sec.id]; if (c && c.length){ doc.setFontSize(8.5); doc.setTextColor(120); para('Sources: ' + c.map(function(x){ return x.title || x.url; }).join('; ')); doc.setTextColor(0); doc.setFontSize(10.5); } });
      // Financials
      var pj = projection(), cf = cashflow();
      var cw = [W - 2 * M - 3 * 90, 90, 90, 90];
      heading('3-year projection');
      row(['Line', 'Year 1', 'Year 2', 'Year 3'], cw, true);
      (S.data.fin.revenue || []).forEach(function(l){ row([l.name || '(revenue)', money(pj.rev[l.id][1]), money(pj.rev[l.id][2]), money(pj.rev[l.id][3])], cw); });
      row(['Total revenue', money(pj.revTot[1]), money(pj.revTot[2]), money(pj.revTot[3])], cw, true);
      (S.data.fin.expenses || []).forEach(function(l){ row([l.name || '(expense)', money(pj.exp[l.id][1]), money(pj.exp[l.id][2]), money(pj.exp[l.id][3])], cw); });
      row(['Total expenses', money(pj.expTot[1]), money(pj.expTot[2]), money(pj.expTot[3])], cw, true);
      row(['Net income', money(pj.net[1]), money(pj.net[2]), money(pj.net[3])], cw, true);
      y += 10;
      heading('Cash-flow forecast');
      row(['', 'Year 1', 'Year 2', 'Year 3'], cw, true);
      row(['Opening cash', money(cf.yr[1].open), money(cf.yr[2].open), money(cf.yr[3].open)], cw);
      row(['Cash in', money(cf.yr[1].inflow), money(cf.yr[2].inflow), money(cf.yr[3].inflow)], cw);
      row(['Cash out', money(cf.yr[1].outflow), money(cf.yr[2].outflow), money(cf.yr[3].outflow)], cw);
      row(['Closing cash', money(cf.yr[1].close), money(cf.yr[2].close), money(cf.yr[3].close)], cw, true);
      if (S.data.notes && S.data.notes.assumptions){ y += 10; heading('Assumptions'); para(S.data.notes.assumptions); }
      // Footer page numbers
      var n = doc.internal.getNumberOfPages();
      for (var i = 1; i <= n; i++){ doc.setPage(i); doc.setFontSize(8); doc.setTextColor(140); doc.text('Page ' + i + ' of ' + n, W - M, H - 24, { align: 'right' }); doc.text(String(p.legalName || 'Business plan'), M, H - 24); doc.setTextColor(0); }
      doc.save('business-plan-' + today() + '.pdf');
    }, function(){ K().dlgAlert('Could not load the PDF generator (offline?).'); });
  }

  // ---- Export: PowerPoint (pptxgenjs lazy-loaded from cdnjs) ------------------
  var _pptxLoading = null;
  function ensurePptx(cb, onerr){
    if (window.PptxGenJS){ cb(); return; }
    if (_pptxLoading){ _pptxLoading.then(cb, onerr); return; }
    _pptxLoading = new Promise(function(resolve, reject){
      var s = document.createElement('script');
      s.src = 'https://cdnjs.cloudflare.com/ajax/libs/pptxgenjs/3.12.0/pptxgen.bundle.min.js';
      s.onload = resolve; s.onerror = function(){ reject(new Error('pptxgenjs load failed')); };
      document.head.appendChild(s);
    });
    _pptxLoading.then(cb, onerr);
  }
  function exportPptx(){
    collectDom();
    ensurePptx(function(){
      try {
        var p = S.data.profile, pj = projection(), cf = cashflow();
        var pptx = new window.PptxGenJS();
        pptx.defineLayout({ name: 'W', width: 13.33, height: 7.5 }); pptx.layout = 'W';
        var INK = '223F35', ACCENT = '2E5E4E', AMBER = 'D9922E', MUTED = '696960';
        // Title
        var t = pptx.addSlide(); t.background = { color: 'FAFAF8' };
        t.addText(String(p.legalName || 'Proctor Solutions'), { x: 0.8, y: 2.4, w: 11.7, h: 1, fontSize: 40, bold: true, color: INK });
        t.addText('Business Plan', { x: 0.8, y: 3.4, w: 11.7, h: 0.6, fontSize: 22, color: ACCENT });
        var sub = []; if (p.tagline) sub.push(p.tagline); if (p.preparedFor) sub.push('Prepared for ' + p.preparedFor); sub.push(p.date || today());
        t.addText(sub.join('   |   '), { x: 0.8, y: 4.1, w: 11.7, h: 0.5, fontSize: 13, color: MUTED });
        t.addShape(pptx.ShapeType.rect, { x: 0.8, y: 2.25, w: 2.2, h: 0.08, fill: { color: AMBER } });
        // Narrative slides
        SECTIONS.forEach(function(sec){
          var v = S.data.sections[sec.id]; if (!v || !v.trim()) return;
          var sl = pptx.addSlide(); sl.background = { color: 'FFFFFF' };
          sl.addText(sec.title, { x: 0.7, y: 0.5, w: 12, h: 0.7, fontSize: 24, bold: true, color: INK });
          sl.addShape(pptx.ShapeType.rect, { x: 0.7, y: 1.2, w: 1.6, h: 0.06, fill: { color: AMBER } });
          sl.addText(String(v).slice(0, 1600), { x: 0.7, y: 1.5, w: 12, h: 5.4, fontSize: 14, color: '222222', valign: 'top', lineSpacingMultiple: 1.1 });
        });
        // Projection slide
        function money2(n){ return '$' + (Number(n) || 0).toLocaleString('en-CA', { minimumFractionDigits: 0, maximumFractionDigits: 0 }); }
        var ps = pptx.addSlide(); ps.background = { color: 'FFFFFF' };
        ps.addText('3-year projection', { x: 0.7, y: 0.5, w: 12, h: 0.7, fontSize: 24, bold: true, color: INK });
        var rowsP = [[{ text: 'Line', options: { bold: true } }, { text: 'Year 1', options: { bold: true, align: 'right' } }, { text: 'Year 2', options: { bold: true, align: 'right' } }, { text: 'Year 3', options: { bold: true, align: 'right' } }]];
        (S.data.fin.revenue || []).forEach(function(l){ rowsP.push([l.name || '(revenue)', { text: money2(pj.rev[l.id][1]), options: { align: 'right' } }, { text: money2(pj.rev[l.id][2]), options: { align: 'right' } }, { text: money2(pj.rev[l.id][3]), options: { align: 'right' } }]); });
        rowsP.push([{ text: 'Total revenue', options: { bold: true } }, { text: money2(pj.revTot[1]), options: { bold: true, align: 'right' } }, { text: money2(pj.revTot[2]), options: { bold: true, align: 'right' } }, { text: money2(pj.revTot[3]), options: { bold: true, align: 'right' } }]);
        rowsP.push([{ text: 'Total expenses', options: { bold: true } }, { text: money2(pj.expTot[1]), options: { bold: true, align: 'right' } }, { text: money2(pj.expTot[2]), options: { bold: true, align: 'right' } }, { text: money2(pj.expTot[3]), options: { bold: true, align: 'right' } }]);
        rowsP.push([{ text: 'Net income', options: { bold: true, color: ACCENT } }, { text: money2(pj.net[1]), options: { bold: true, align: 'right', color: ACCENT } }, { text: money2(pj.net[2]), options: { bold: true, align: 'right', color: ACCENT } }, { text: money2(pj.net[3]), options: { bold: true, align: 'right', color: ACCENT } }]);
        ps.addTable(rowsP, { x: 0.7, y: 1.4, w: 12, fontSize: 13, border: { type: 'solid', color: 'E8E6DF', pt: 1 }, color: '222222' });
        // Cash-flow slide
        var cs = pptx.addSlide(); cs.background = { color: 'FFFFFF' };
        cs.addText('Cash-flow forecast', { x: 0.7, y: 0.5, w: 12, h: 0.7, fontSize: 24, bold: true, color: INK });
        var rowsC = [[{ text: '', options: { bold: true } }, { text: 'Year 1', options: { bold: true, align: 'right' } }, { text: 'Year 2', options: { bold: true, align: 'right' } }, { text: 'Year 3', options: { bold: true, align: 'right' } }]];
        [['Opening cash', 'open'], ['Cash in', 'inflow'], ['Cash out', 'outflow'], ['Closing cash', 'close']].forEach(function(r){
          rowsC.push([{ text: r[0], options: { bold: r[1] === 'close' } }, { text: money2(cf.yr[1][r[1]]), options: { align: 'right', bold: r[1] === 'close' } }, { text: money2(cf.yr[2][r[1]]), options: { align: 'right', bold: r[1] === 'close' } }, { text: money2(cf.yr[3][r[1]]), options: { align: 'right', bold: r[1] === 'close' } }]);
        });
        cs.addTable(rowsC, { x: 0.7, y: 1.4, w: 12, fontSize: 13, border: { type: 'solid', color: 'E8E6DF', pt: 1 }, color: '222222' });
        pptx.writeFile({ fileName: 'business-plan-' + today() + '.pptx' });
      } catch (e){ K().dlgAlert('Could not build the deck: ' + String(e && e.message || e)); }
    }, function(){ K().dlgAlert('Could not load the PowerPoint generator (offline?).'); });
  }

  // ---- Wire dynamic inputs (AI buttons / line edits are via data-act) --------
  function wire(){ /* inputs persist via collectDom() on save/export; nothing per-keystroke */ }

  // ---- Events ----------------------------------------------------------------
  document.addEventListener('click', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-act^="bp-"]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    if (act === 'bp-tab'){ collectDom(); go(el.getAttribute('data-tab') || 'narrative'); return; }
    if (act === 'bp-save'){ save(); return; }
    if (act === 'bp-ai'){ aiDraft(el.getAttribute('data-sec'), el); return; }
    if (act === 'bp-line-add'){ collectDom(); var kind = el.getAttribute('data-kind'); (kind === 'rev' ? S.data.fin.revenue : S.data.fin.expenses).push({ id: uid(), name: '', year1Monthly: 0, growthPct: 0, code: '' }); window.renderBusinessPlan(); return; }
    if (act === 'bp-line-rm'){ collectDom(); var k2 = el.getAttribute('data-kind'), id = el.getAttribute('data-id'); var arr = k2 === 'rev' ? S.data.fin.revenue : S.data.fin.expenses; for (var i = 0; i < arr.length; i++){ if (arr[i].id === id){ arr.splice(i, 1); break; } } window.renderBusinessPlan(); return; }
    if (act === 'bp-export-pdf'){ exportPdf(); return; }
    if (act === 'bp-export-pptx'){ exportPptx(); return; }
  });
  document.addEventListener('change', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-act^="bp-bva-"]') : null;
    if (!el) return;
    if (el.getAttribute('data-act') === 'bp-bva-from'){ S.bvaFrom = el.value; window.renderBusinessPlan(); }
    else if (el.getAttribute('data-act') === 'bp-bva-to'){ S.bvaTo = el.value; window.renderBusinessPlan(); }
  });
})();
