/* bookkeeping.js - Platform Admin "Bookkeeping" tab.
 *
 * A simple DOUBLE-ENTRY bookkeeping ledger for Proctor Solutions (the platform
 * owner's own business), anchored in the control-plane admin panel so income
 * earned and expenses incurred through the business are tracked in one place,
 * connected to the invoices produced on the nation Finance tabs.
 *
 *   - Chart of accounts: a seeded, editable list (asset / liability / equity /
 *     income / expense), each with a normal balance side; contra accounts
 *     (accumulated depreciation, shareholder draws) flip their parent's side.
 *   - Journal: dated entries, each with balanced debit/credit lines. Guided
 *     forms (Record income, Record expense, Transfer, General journal) build
 *     the lines for you, with HST handled automatically.
 *   - Reports: Trial Balance (as-at), Profit & Loss (period), Balance Sheet
 *     (as-at) - all computed client-side from the posted lines.
 *
 * Schema: supabase/platform/bookkeeping.sql (run on the platform project).
 * Uses the helper kit admin.js exposes as window._adminKit. All buttons go
 * through data-act (the panel CSP blocks inline handlers); the guided-entry
 * modal wires its own inputs directly (JS properties, which CSP allows).
 */
(function () {
  'use strict';

  function K(){ return window._adminKit; }
  function esc(s){ return K().esc(s); }
  function money(n){ var v = Number(n) || 0; return (v < 0 ? '-$' : '$') + Math.abs(v).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); }
  function r2(n){ return Math.round((Number(n) || 0) * 100) / 100; }
  function today(){ return new Date().toISOString().slice(0, 10); }
  function yearStart(){ return today().slice(0, 4) + '-01-01'; }
  function num(v){ var n = parseFloat(v); return isNaN(n) ? 0 : n; }

  // Ontario HST default; editable per entry. Persisted per-device so the owner
  // does not re-pick it each time.
  function defaultHstRate(){
    try { var v = localStorage.getItem('bk_hst_rate'); if (v != null && v !== '') return num(v); } catch(e){}
    return 13;
  }
  function rememberHstRate(r){ try { localStorage.setItem('bk_hst_rate', String(r)); } catch(e){} }

  var S = { loaded: false, accounts: [], entries: [], view: 'journal',
            jFrom: '', jTo: '', rTB: today(), rPLfrom: yearStart(), rPLto: today(), rBS: today(),
            rHSTfrom: yearStart(), rHSTto: today(),
            bank: null, scanBusy: false, invoices: null, invBusy: false,
            trips: null, mYear: (new Date().getUTCFullYear()) };

  // ---- Styles (scoped to #bk-root, injected once) ----------------------------
  function ensureStyle(){
    if (document.getElementById('bk-style')) return;
    var s = document.createElement('style'); s.id = 'bk-style';
    s.textContent =
      '#bk-root .bk-kpis{display:grid;grid-template-columns:repeat(4,1fr);gap:10px;margin-top:14px}'
    + '@media(max-width:720px){#bk-root .bk-kpis{grid-template-columns:repeat(2,1fr)}}'
    + '#bk-root .bk-kpi{border:1px solid var(--line);border-radius:11px;padding:12px 14px;background:var(--bg)}'
    + '#bk-root .bk-kpi .l{font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted)}'
    + '#bk-root .bk-kpi .v{font-size:22px;font-weight:800;margin-top:3px;font-family:var(--serif,Georgia,serif);font-variant-numeric:tabular-nums}'
    + '#bk-root .bk-kpi .m{font-size:11px;color:var(--muted);margin-top:2px}'
    + '#bk-root .bk-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:18px 0 4px;border-bottom:1px solid var(--line);padding-bottom:10px}'
    + '#bk-root .bk-tab{border:1px solid var(--hair);background:var(--surface);border-radius:999px;padding:7px 15px;font:inherit;font-size:13px;font-weight:700;cursor:pointer;color:var(--muted)}'
    + '#bk-root .bk-tab.on{background:var(--accent);border-color:var(--accent);color:var(--on-accent,#fff)}'
    + '#bk-root .bk-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin:14px 0}'
    + '#bk-root .bk-bar .sp{flex:1 1 auto}'
    + '#bk-root .bk-bar label{font-size:11px;font-weight:700;color:var(--muted);text-transform:uppercase;letter-spacing:.4px;margin:0 2px 0 8px}'
    + '#bk-root .bk-bar input[type=date]{padding:7px 9px;font-size:13px;border:1px solid var(--hair);border-radius:8px;background:var(--surface);color:var(--ink)}'
    + '#bk-root .bk-card{border:1px solid var(--line);border-radius:12px;background:var(--surface);box-shadow:var(--shadow,0 1px 2px rgba(0,0,0,.04));overflow:hidden;margin-top:14px}'
    + '#bk-root .bk-card-h{padding:12px 16px;border-bottom:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:10px}'
    + '#bk-root .bk-card-h h3{margin:0;font-size:15px;font-weight:800}'
    + '#bk-root .bk-card-h .sub{margin:2px 0 0;font-size:12px;color:var(--muted)}'
    + '#bk-root .tbl-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}'
    + '#bk-root table{width:100%;border-collapse:collapse;font-size:13px}'
    + '#bk-root thead th{text-align:left;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);padding:9px 14px;border-bottom:1px solid var(--line);white-space:nowrap}'
    + '#bk-root tbody td{padding:9px 14px;border-bottom:1px solid var(--hair);vertical-align:top}'
    + '#bk-root tbody tr:last-child td{border-bottom:none}'
    + '#bk-root tbody tr.clickable{cursor:pointer}#bk-root tbody tr.clickable:hover{background:var(--bg)}'
    + '#bk-root .num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}'
    + '#bk-root .tot td{font-weight:800;border-top:2px solid var(--line);background:var(--bg)}'
    + '#bk-root .acode{font-weight:700;color:var(--muted);font-variant-numeric:tabular-nums}'
    + '#bk-root .pill{display:inline-block;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;padding:2px 8px;border-radius:999px;background:var(--accent-light,#ecf3f0);color:var(--accent,#2E5E4E)}'
    + '#bk-root .pill.manual{background:#f4f4f0;color:#696960}'
    + '#bk-root .pill.income{background:#dcfce7;color:#166534}'
    + '#bk-root .pill.expense{background:#fee2e2;color:#991b1b}'
    + '#bk-root .pill.transfer{background:#e0e7ff;color:#3730a3}'
    + '#bk-root .pill.invoice,#bk-root .pill.scan,#bk-root .pill.bank{background:#fef9c3;color:#854d0e}'
    + '#bk-root .pill.void{background:#fee2e2;color:#991b1b}'
    + '#bk-root .muted{color:var(--muted)}'
    + '#bk-root .right{text-align:right}'
    + '#bk-root .empty{padding:30px 16px;text-align:center;color:var(--muted);font-size:13px}'
    + '#bk-root .note{font-size:12px;color:var(--muted);line-height:1.5;margin:8px 2px 0}'
    + '#bk-root .warn{background:#fffbeb;border:1px solid #fde68a;color:#7a5c00;border-radius:10px;padding:12px 14px;font-size:12.5px;line-height:1.5;margin-top:14px}'
    + '#bk-root .ok{color:var(--ok,#15803d);font-weight:700}#bk-root .bad{color:var(--danger,#b91c1c);font-weight:700}'
    + '#bk-root .btns{display:flex;flex-wrap:wrap;gap:8px;align-items:center}'
    // guided-entry / chart modal overlay
    + '.bk-ov{position:fixed;inset:0;background:rgba(17,17,16,.55);display:flex;align-items:flex-start;justify-content:center;z-index:9999;padding:24px 16px;overflow:auto}'
    + '.bk-modal{background:var(--surface);border-radius:14px;box-shadow:0 18px 50px rgba(0,0,0,.3);max-width:620px;width:100%;overflow:hidden;margin:auto}'
    + '.bk-modal-hd{background:var(--dark,#223F35);color:#fff;padding:13px 18px;font-weight:700;font-size:15px;display:flex;align-items:center;gap:8px}'
    + '.bk-modal-hd .dot{width:8px;height:8px;border-radius:50%;background:var(--accent);flex-shrink:0}'
    + '.bk-modal-hd .x{margin-left:auto;background:none;border:none;color:#fff;font-size:22px;line-height:1;cursor:pointer;opacity:.85}'
    + '.bk-modal-bd{padding:16px 18px}'
    + '.bk-modal-bd label{display:block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--muted);margin:12px 0 4px}'
    + '.bk-modal-bd input,.bk-modal-bd select,.bk-modal-bd textarea{width:100%;box-sizing:border-box;padding:9px 11px;border:1px solid var(--hair);border-radius:9px;font-family:inherit;font-size:14px;background:var(--surface);color:var(--ink)}'
    + '.bk-grid2{display:grid;grid-template-columns:1fr 1fr;gap:0 14px}'
    + '.bk-grid3{display:grid;grid-template-columns:1fr 1fr 1fr;gap:0 14px}'
    + '@media(max-width:560px){.bk-grid2,.bk-grid3{grid-template-columns:1fr}}'
    + '.bk-grid2 .full,.bk-grid3 .full{grid-column:1/-1}'
    + '.bk-prev{border:1px solid var(--line);border-radius:10px;background:var(--bg);margin-top:16px;overflow:hidden}'
    + '.bk-prev-h{padding:8px 12px;font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:.5px;color:var(--muted);border-bottom:1px solid var(--line);display:flex;justify-content:space-between}'
    + '.bk-prev table{width:100%;border-collapse:collapse;font-size:13px}'
    + '.bk-prev td{padding:6px 12px;border-bottom:1px solid var(--hair)}'
    + '.bk-prev td.num{text-align:right;font-variant-numeric:tabular-nums}'
    + '.bk-prev .bal{padding:7px 12px;font-size:12px;font-weight:700;display:flex;justify-content:space-between}'
    + '.bk-jl-row{display:grid;grid-template-columns:1fr 110px 110px 28px;gap:8px;align-items:center;margin-top:8px}'
    + '.bk-jl-row input,.bk-jl-row select{margin:0}'
    + '.bk-jl-rm{background:none;border:1px solid var(--hair);border-radius:8px;cursor:pointer;color:var(--danger,#b91c1c);font-size:16px;line-height:1;padding:6px 0}'
    + '.bk-modal-ft{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;padding:6px 18px 18px;align-items:center}'
    + '.bk-modal-ft .sp{flex:1 1 auto}'
    + '.bk-err{color:var(--danger,#b91c1c);font-size:12.5px;font-weight:600;margin-top:10px;min-height:1px}'
    // Drag & drop upload zone (used in #bk-root AND in the modal, so unscoped).
    + '.bk-drop{display:block;border:2px dashed var(--hair);border-radius:12px;background:var(--bg);padding:26px 18px;text-align:center;cursor:pointer;transition:border-color .15s,background .15s;box-sizing:border-box}'
    + '.bk-drop:hover{border-color:var(--accent)}'
    + '.bk-drop.bk-drop-over{border-color:var(--accent);background:var(--accent-light,#ecf3f0)}'
    + '.bk-drop input[type=file]{display:none}'
    + '.bk-drop .ic{font-size:26px;line-height:1;display:block;color:var(--accent)}'
    + '.bk-drop .t{display:block;font-weight:700;font-size:14px;margin-top:8px;color:var(--ink)}'
    + '.bk-drop .s{display:block;font-size:12px;color:var(--muted);margin-top:3px}'
    + '.bk-drop.compact{padding:14px 16px}.bk-drop.compact .ic{font-size:20px}.bk-drop.compact .t{font-size:13px;margin-top:4px}';
    document.head.appendChild(s);
  }

  // ---- Data ------------------------------------------------------------------
  async function load(force){
    if (S.loaded && !force) return;
    var ar = await K().api('GET', '/ps_gl_accounts?order=type.asc,sort.asc,code.asc');
    S.accounts = ar.ok ? (await ar.json()) : [];
    // Entries with their lines embedded (PostgREST resource embedding via the FK).
    var er = await K().api('GET', '/ps_journal_entries?select=*,lines:ps_journal_lines(*)&order=entry_date.desc,created_at.desc');
    S.entries = er.ok ? (await er.json()) : [];
    // Keep each entry's lines in a stable order.
    S.entries.forEach(function(e){ (e.lines || []).sort(function(a, b){ return (a.sort || 0) - (b.sort || 0); }); });
    S.loaded = true;
  }
  function acct(id){ for (var i = 0; i < S.accounts.length; i++){ if (S.accounts[i].id === id) return S.accounts[i]; } return null; }
  function acctByCode(c){ for (var i = 0; i < S.accounts.length; i++){ if (S.accounts[i].code === c) return S.accounts[i]; } return null; }
  function liveAccounts(types){
    return S.accounts.filter(function(a){ return !a.archived && (!types || types.indexOf(a.type) !== -1); });
  }
  var TYPE_LABEL = { asset:'Assets', liability:'Liabilities', equity:'Equity', income:'Income', expense:'Expenses' };

  // ---- Reporting math --------------------------------------------------------
  // net = debit - credit over non-void lines within [from,to] (inclusive).
  // Debit-normal accounts (asset/expense) read positive when net>0.
  function balances(from, to){
    var m = {}; // code -> {debit, credit, net}
    S.accounts.forEach(function(a){ m[a.code] = { debit: 0, credit: 0, net: 0 }; });
    S.entries.forEach(function(e){
      if (e.void) return;
      if (from && e.entry_date < from) return;
      if (to && e.entry_date > to) return;
      (e.lines || []).forEach(function(l){
        var b = m[l.account_code] || (m[l.account_code] = { debit: 0, credit: 0, net: 0 });
        b.debit += num(l.debit); b.credit += num(l.credit);
      });
    });
    Object.keys(m).forEach(function(c){ m[c].net = r2(m[c].debit - m[c].credit); });
    return m;
  }

  // ---- KPIs ------------------------------------------------------------------
  function kpis(){
    var ytd = balances(yearStart(), today());
    var all = balances('', today());
    var income = 0, expense = 0, bank = 0;
    S.accounts.forEach(function(a){
      if (a.type === 'income')  income  += -ytd[a.code].net;   // credit-normal
      if (a.type === 'expense') expense +=  ytd[a.code].net;   // debit-normal
      if (a.subtype === 'bank') bank    +=  all[a.code].net;   // debit-normal
    });
    var net = r2(income - expense);
    return '<div class="bk-kpis">'
      + kpi('Income this year', money(income), 'Jan 1 to today')
      + kpi('Expenses this year', money(expense), 'Jan 1 to today')
      + kpi('Net income', money(net), net >= 0 ? 'Profit YTD' : 'Loss YTD')
      + kpi('Bank balance', money(bank), 'All operating accounts')
      + '</div>';
  }
  function kpi(l, v, m){ return '<div class="bk-kpi"><div class="l">' + esc(l) + '</div><div class="v">' + esc(v) + '</div><div class="m">' + esc(m) + '</div></div>'; }

  // ---- Sub-tab bar -----------------------------------------------------------
  var TABS = [
    ['journal', 'Journal'], ['chart', 'Chart of accounts'], ['reports', 'Reports'],
    ['scan', 'Scan invoice'], ['reconcile', 'Reconcile'], ['income', 'Income from invoices'],
    ['vehicle', 'Vehicle & mileage']
  ];
  function tabBar(){
    return '<div class="bk-tabs">' + TABS.map(function(t){
      return '<button type="button" class="bk-tab' + (S.view === t[0] ? ' on' : '') + '" data-act="bk-tab" data-tab="' + t[0] + '">' + esc(t[1]) + '</button>';
    }).join('') + '</div>';
  }

  // ---- Render ----------------------------------------------------------------
  window.renderBookkeeping = async function(force){
    ensureStyle();
    var root = document.getElementById('bk-root'); if (!root) return;
    try {
      await load(force);
    } catch (e){
      root.innerHTML = '<div class="warn">Could not load the bookkeeping ledger. If this is the first run, apply <code>supabase/platform/bookkeeping.sql</code> in the platform SQL Editor, then refresh. <span class="muted">(' + esc(String(e && e.message || e)) + ')</span></div>';
      return;
    }
    if (!S.accounts.length){
      root.innerHTML = '<div class="warn">No chart of accounts found. Apply <code>supabase/platform/bookkeeping.sql</code> in the platform SQL Editor (it seeds the default chart), then <button class="btn sm" type="button" data-act="bk-refresh">Refresh</button>.</div>';
      return;
    }
    var body;
    if (S.view === 'journal')        body = viewJournal();
    else if (S.view === 'chart')     body = viewChart();
    else if (S.view === 'reports')   body = viewReports();
    else if (S.view === 'scan')      body = viewScan();
    else if (S.view === 'reconcile') body = viewReconcile();
    else if (S.view === 'income')  { await loadInvoices(); body = viewIncome(); }
    else if (S.view === 'vehicle') { await loadTrips(); body = viewVehicle(); }
    else                             body = '';
    root.innerHTML = kpis() + tabBar() + body;
  };
  function go(view){ S.view = view; window.renderBookkeeping(); try { window.scrollTo(0, 0); } catch(e){} }

  // ---- Journal ---------------------------------------------------------------
  function viewJournal(){
    var from = S.jFrom, to = S.jTo;
    var rows = S.entries.filter(function(e){
      if (from && e.entry_date < from) return false;
      if (to && e.entry_date > to) return false;
      return true;
    });
    var h = '<div class="bk-bar">'
      + '<div class="btns">'
      +   '<button class="btn sm" type="button" data-act="bk-new-income">+ Record income</button>'
      +   '<button class="btn sm" type="button" data-act="bk-new-expense">+ Record expense</button>'
      +   '<button class="btn sm ghost" type="button" data-act="bk-new-transfer">Transfer</button>'
      +   '<button class="btn sm ghost" type="button" data-act="bk-new-journal">General journal</button>'
      + '</div>'
      + '<span class="sp"></span>'
      + '<label>From</label><input type="date" data-act="bk-jfrom" value="' + esc(from) + '"/>'
      + '<label>To</label><input type="date" data-act="bk-jto" value="' + esc(to) + '"/>'
      + '<button class="btn sm ghost" type="button" data-act="bk-journal-csv">Export CSV</button>'
      + '</div>';
    h += '<div class="bk-card"><div class="tbl-wrap"><table><thead><tr>'
      + '<th>Date</th><th>Memo</th><th>Accounts</th><th>Type</th><th class="num">Amount</th><th></th>'
      + '</tr></thead><tbody>';
    if (!rows.length){
      h += '<tr><td colspan="6"><div class="empty">No journal entries yet. Use <b>Record income</b> or <b>Record expense</b> to post your first transaction.</div></td></tr>';
    } else {
      rows.forEach(function(e){
        var lines = e.lines || [];
        var amt = 0; lines.forEach(function(l){ amt += num(l.debit); });
        var accts = lines.map(function(l){
          var a = acctByCode(l.account_code);
          var side = num(l.debit) > 0 ? 'Dr' : 'Cr';
          return '<span class="muted">' + side + '</span> ' + esc(l.account_code) + ' ' + esc(a ? a.name : '');
        }).join('<br>');
        h += '<tr class="clickable" data-act="bk-view-entry" data-id="' + esc(e.id) + '">'
          + '<td class="muted" style="white-space:nowrap">' + esc(e.entry_date) + '</td>'
          + '<td>' + esc(e.memo || '') + (e.ref ? '<br><span class="muted" style="font-size:11px">Ref: ' + esc(e.ref) + '</span>' : '') + '</td>'
          + '<td style="font-size:12px;line-height:1.5">' + accts + '</td>'
          + '<td><span class="pill ' + esc(e.source || 'manual') + '">' + esc(e.source || 'manual') + '</span>' + (e.void ? ' <span class="pill void">Void</span>' : '') + '</td>'
          + '<td class="num">' + money(amt) + '</td>'
          + '<td class="right">' + (e.attachment_path ? '<button class="btn sm ghost" type="button" data-act="bk-view-doc" data-path="' + esc(e.attachment_path) + '" title="View attached document">&#128206;</button> ' : '') + (e.void ? '' : '<button class="btn sm ghost" type="button" data-act="bk-void" data-id="' + esc(e.id) + '">Void</button>') + '</td>'
          + '</tr>';
      });
    }
    h += '</tbody></table></div></div>';
    h += '<p class="note">Every entry is double-entry: total debits equal total credits. Voiding keeps the entry for the audit trail but removes it from the reports and balances.</p>';
    return h;
  }

  // ---- Chart of accounts -----------------------------------------------------
  function viewChart(){
    var all = balances('', today());
    var h = '<div class="bk-bar"><div class="btns"><button class="btn sm" type="button" data-act="bk-acct-new">+ Add account</button></div>'
      + '<span class="sp"></span><span class="note" style="margin:0">Balances shown are all-time, as at today.</span></div>';
    ['asset', 'liability', 'equity', 'income', 'expense'].forEach(function(type){
      var list = S.accounts.filter(function(a){ return a.type === type; });
      if (!list.length) return;
      h += '<div class="bk-card"><div class="bk-card-h"><div><h3>' + esc(TYPE_LABEL[type]) + '</h3></div></div>'
        + '<div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Account</th><th>Normal</th><th class="num">Balance</th><th></th></tr></thead><tbody>';
      list.forEach(function(a){
        var net = all[a.code] ? all[a.code].net : 0;
        var shown = (a.normal_balance === 'credit') ? -net : net;
        h += '<tr>'
          + '<td class="acode">' + esc(a.code) + '</td>'
          + '<td>' + esc(a.name) + (a.is_contra ? ' <span class="muted">(contra)</span>' : '') + (a.archived ? ' <span class="pill void">Archived</span>' : '') + '</td>'
          + '<td class="muted">' + esc(a.normal_balance === 'credit' ? 'Credit' : 'Debit') + '</td>'
          + '<td class="num">' + money(shown) + '</td>'
          + '<td class="right"><button class="btn sm ghost" type="button" data-act="bk-acct-edit" data-id="' + esc(a.id) + '">Edit</button></td>'
          + '</tr>';
      });
      h += '</tbody></table></div></div>';
    });
    return h;
  }

  // ---- Reports ---------------------------------------------------------------
  function viewReports(){
    return reportTrialBalance() + reportPL() + reportBalanceSheet() + reportHstReturn();
  }
  // GST/HST return: sales (line 101), HST collected (103), ITCs (106), net (109),
  // with the supporting listing of every entry that touched the HST account.
  function reportHstReturn(){
    var from = S.rHSTfrom, to = S.rHSTto;
    var hstAcct = S.accounts.filter(function(a){ return a.subtype === 'hst'; })[0];
    var hstCode = (hstAcct && hstAcct.code) || '2100';
    var collected = 0, itc = 0, listing = [];
    var salesByTreat = { taxable: 0, zero: 0, exempt: 0, other: 0 };
    S.entries.forEach(function(e){
      if (e.void) return;
      if (from && e.entry_date < from) return;
      if (to && e.entry_date > to) return;
      var c = 0, d = 0, inc = 0;
      (e.lines || []).forEach(function(l){
        if (l.account_code === hstCode){ c += num(l.credit); d += num(l.debit); }
        var a = acctByCode(l.account_code); if (a && a.type === 'income') inc += num(l.credit) - num(l.debit);
      });
      if (c > 0.005){ collected += c; listing.push({ date: e.entry_date, memo: e.memo || '', ref: e.ref || '', kind: 'collected', amount: r2(c) }); }
      if (d > 0.005){ itc += d; listing.push({ date: e.entry_date, memo: e.memo || '', ref: e.ref || '', kind: 'itc', amount: r2(d) }); }
      if (inc > 0.005){
        var bk = e.tax_treatment === 'zero_rated' ? 'zero'
               : e.tax_treatment === 'exempt' ? 'exempt'
               : (e.tax_treatment === 'taxable_incl' || e.tax_treatment === 'taxable_add') ? 'taxable'
               : (c > 0.005 ? 'taxable' : 'other');   // legacy: treat HST-bearing as taxable
        salesByTreat[bk] += inc;
      }
    });
    var m = balances(from, to), sales = 0;
    S.accounts.forEach(function(a){ if (a.type === 'income') sales += -m[a.code].net; });
    collected = r2(collected); itc = r2(itc); sales = r2(sales);
    ['taxable', 'zero', 'exempt', 'other'].forEach(function(k){ salesByTreat[k] = r2(salesByTreat[k]); });
    var net = r2(collected - itc);
    listing.sort(function(a, b){ return a.date < b.date ? -1 : (a.date > b.date ? 1 : 0); });
    var listRows = listing.map(function(r){
      return '<tr><td class="muted" style="white-space:nowrap">' + esc(r.date) + '</td>'
        + '<td>' + esc(r.memo || '(no memo)') + (r.ref ? ' <span class="muted">' + esc(r.ref) + '</span>' : '') + '</td>'
        + '<td>' + (r.kind === 'collected' ? '<span class="pill income">HST collected</span>' : '<span class="pill expense">ITC</span>') + '</td>'
        + '<td class="num">' + (r.kind === 'collected' ? money(r.amount) : '') + '</td>'
        + '<td class="num">' + (r.kind === 'itc' ? money(r.amount) : '') + '</td></tr>';
    }).join('');
    return '<div class="bk-card"><div class="bk-card-h"><div><h3>GST/HST Return</h3><p class="sub">' + esc(from) + ' to ' + esc(to) + '</p></div>'
      + '<div class="btns"><label class="note" style="margin:0">From</label><input type="date" data-act="bk-hst-from" value="' + esc(from) + '" style="padding:6px 8px;font-size:13px;border:1px solid var(--hair);border-radius:8px"/>'
      + '<label class="note" style="margin:0">To</label><input type="date" data-act="bk-hst-to" value="' + esc(to) + '" style="padding:6px 8px;font-size:13px;border:1px solid var(--hair);border-radius:8px"/></div></div>'
      + '<div class="tbl-wrap"><table><tbody>'
      + '<tr><td style="width:60px;color:var(--muted);font-variant-numeric:tabular-nums">101</td><td>Sales &amp; other revenue <span class="muted">(net of tax)</span></td><td class="num">' + money(sales) + '</td></tr>'
      + (sales > 0.005 ? '<tr><td></td><td class="muted" style="padding-left:28px">Taxable sales</td><td class="num muted">' + money(salesByTreat.taxable) + '</td></tr>'
        + (salesByTreat.zero > 0.005 ? '<tr><td></td><td class="muted" style="padding-left:28px">Zero-rated sales (0%)</td><td class="num muted">' + money(salesByTreat.zero) + '</td></tr>' : '')
        + (salesByTreat.exempt > 0.005 ? '<tr><td></td><td class="muted" style="padding-left:28px">Exempt sales</td><td class="num muted">' + money(salesByTreat.exempt) + '</td></tr>' : '')
        + (salesByTreat.other > 0.005 ? '<tr><td></td><td class="muted" style="padding-left:28px">Other / unclassified</td><td class="num muted">' + money(salesByTreat.other) + '</td></tr>' : '') : '')
      + '<tr><td style="color:var(--muted)">103</td><td>HST collected on sales</td><td class="num">' + money(collected) + '</td></tr>'
      + '<tr><td style="color:var(--muted)">106</td><td>Input tax credits (ITCs)</td><td class="num">' + money(itc) + '</td></tr>'
      + '<tr class="tot"><td style="color:var(--muted)">109</td><td>Net tax &mdash; ' + (net >= 0 ? 'owing to CRA' : 'refund from CRA') + '</td><td class="num ' + (net >= 0 ? '' : 'ok') + '">' + money(Math.abs(net)) + '</td></tr>'
      + '</tbody></table></div>'
      + '<div class="bk-card-h" style="border-top:1px solid var(--line)"><div><h3 style="font-size:13px">Listing</h3><p class="sub">Every entry that touched GST/HST Payable (' + esc(hstCode) + ')</p></div></div>'
      + '<div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Entry</th><th>Type</th><th class="num">Collected</th><th class="num">ITC</th></tr></thead><tbody>'
      + (listRows || '<tr><td colspan="5"><div class="empty">No HST activity in this period.</div></td></tr>')
      + '</tbody><tfoot><tr class="tot"><td colspan="3">Totals</td><td class="num">' + money(collected) + '</td><td class="num">' + money(itc) + '</td></tr></tfoot></table></div></div>'
      + '<p class="note">Net tax = HST collected (line 103) minus ITCs (line 106). A positive figure is remitted to the CRA; a negative figure is a refund. Meals &amp; entertainment entries claim only 50% of their HST as an ITC, per the CRA rule.</p>';
  }
  function reportTrialBalance(){
    var m = balances('', S.rTB);
    var td = 0, tc = 0, rows = '';
    S.accounts.forEach(function(a){
      var net = m[a.code].net; if (Math.abs(net) < 0.005) return;
      var dr = net > 0 ? net : 0, cr = net < 0 ? -net : 0; td += dr; tc += cr;
      rows += '<tr><td class="acode">' + esc(a.code) + '</td><td>' + esc(a.name) + '</td>'
        + '<td class="num">' + (dr ? money(dr) : '') + '</td><td class="num">' + (cr ? money(cr) : '') + '</td></tr>';
    });
    var bal = Math.abs(r2(td) - r2(tc)) < 0.005;
    return '<div class="bk-card"><div class="bk-card-h"><div><h3>Trial Balance</h3><p class="sub">As at ' + esc(S.rTB) + '</p></div>'
      + '<div class="btns"><label class="note" style="margin:0">As at</label><input type="date" data-act="bk-tb-date" value="' + esc(S.rTB) + '" style="padding:6px 8px;font-size:13px;border:1px solid var(--hair);border-radius:8px"/></div></div>'
      + '<div class="tbl-wrap"><table><thead><tr><th>Code</th><th>Account</th><th class="num">Debit</th><th class="num">Credit</th></tr></thead><tbody>'
      + (rows || '<tr><td colspan="4"><div class="empty">No balances yet.</div></td></tr>')
      + '</tbody><tfoot><tr class="tot"><td></td><td>Total ' + (bal ? '<span class="ok">in balance</span>' : '<span class="bad">OUT OF BALANCE</span>') + '</td><td class="num">' + money(td) + '</td><td class="num">' + money(tc) + '</td></tr></tfoot></table></div></div>';
  }
  function reportPL(){
    var m = balances(S.rPLfrom, S.rPLto);
    function section(type, sign){
      var rows = '', tot = 0;
      S.accounts.filter(function(a){ return a.type === type; }).forEach(function(a){
        var v = sign * m[a.code].net; if (Math.abs(v) < 0.005) return; tot += v;
        rows += '<tr><td class="acode">' + esc(a.code) + '</td><td>' + esc(a.name) + '</td><td class="num">' + money(v) + '</td></tr>';
      });
      return { rows: rows, tot: r2(tot) };
    }
    var inc = section('income', -1), exp = section('expense', 1);
    var net = r2(inc.tot - exp.tot);
    return '<div class="bk-card"><div class="bk-card-h"><div><h3>Profit &amp; Loss</h3><p class="sub">' + esc(S.rPLfrom) + ' to ' + esc(S.rPLto) + '</p></div>'
      + '<div class="btns"><label class="note" style="margin:0">From</label><input type="date" data-act="bk-pl-from" value="' + esc(S.rPLfrom) + '" style="padding:6px 8px;font-size:13px;border:1px solid var(--hair);border-radius:8px"/>'
      + '<label class="note" style="margin:0">To</label><input type="date" data-act="bk-pl-to" value="' + esc(S.rPLto) + '" style="padding:6px 8px;font-size:13px;border:1px solid var(--hair);border-radius:8px"/></div></div>'
      + '<div class="tbl-wrap"><table><tbody>'
      + '<tr class="tot"><td colspan="2">Income</td><td class="num">' + money(inc.tot) + '</td></tr>'
      + (inc.rows || '<tr><td colspan="3" class="muted" style="padding-left:28px">No income in this period</td></tr>')
      + '<tr class="tot"><td colspan="2">Expenses</td><td class="num">' + money(exp.tot) + '</td></tr>'
      + (exp.rows || '<tr><td colspan="3" class="muted" style="padding-left:28px">No expenses in this period</td></tr>')
      + '<tr class="tot"><td colspan="2">Net ' + (net >= 0 ? 'income' : 'loss') + '</td><td class="num ' + (net >= 0 ? 'ok' : 'bad') + '">' + money(net) + '</td></tr>'
      + '</tbody></table></div></div>';
  }
  function reportBalanceSheet(){
    var m = balances('', S.rBS);
    function section(type, sign){
      var rows = '', tot = 0;
      S.accounts.filter(function(a){ return a.type === type; }).forEach(function(a){
        var v = sign * m[a.code].net; if (Math.abs(v) < 0.005) return; tot += v;
        rows += '<tr><td class="acode">' + esc(a.code) + '</td><td>' + esc(a.name) + '</td><td class="num">' + money(v) + '</td></tr>';
      });
      return { rows: rows, tot: r2(tot) };
    }
    var assets = section('asset', 1), liab = section('liability', -1), eq = section('equity', -1);
    // Current earnings (income - expense, all-time to as-at) not yet closed to
    // retained earnings - shown as its own equity line so the sheet balances.
    var income = 0, expense = 0;
    S.accounts.forEach(function(a){ if (a.type === 'income') income += -m[a.code].net; if (a.type === 'expense') expense += m[a.code].net; });
    var ce = r2(income - expense);
    var eqTotal = r2(eq.tot + ce);
    var lpe = r2(liab.tot + eqTotal);
    var bal = Math.abs(assets.tot - lpe) < 0.005;
    return '<div class="bk-card"><div class="bk-card-h"><div><h3>Balance Sheet</h3><p class="sub">As at ' + esc(S.rBS) + '</p></div>'
      + '<div class="btns"><label class="note" style="margin:0">As at</label><input type="date" data-act="bk-bs-date" value="' + esc(S.rBS) + '" style="padding:6px 8px;font-size:13px;border:1px solid var(--hair);border-radius:8px"/></div></div>'
      + '<div class="tbl-wrap"><table><tbody>'
      + '<tr class="tot"><td colspan="2">Assets</td><td class="num">' + money(assets.tot) + '</td></tr>' + assets.rows
      + '<tr class="tot"><td colspan="2">Liabilities</td><td class="num">' + money(liab.tot) + '</td></tr>' + (liab.rows || '<tr><td colspan="3" class="muted" style="padding-left:28px">None</td></tr>')
      + '<tr class="tot"><td colspan="2">Equity</td><td class="num">' + money(eqTotal) + '</td></tr>' + eq.rows
      + '<tr><td class="acode"></td><td>Current earnings (not yet closed)</td><td class="num">' + money(ce) + '</td></tr>'
      + '<tr class="tot"><td colspan="2">Liabilities + Equity ' + (bal ? '<span class="ok">balances</span>' : '<span class="bad">OUT OF BALANCE</span>') + '</td><td class="num">' + money(lpe) + '</td></tr>'
      + '</tbody></table></div></div>'
      + '<p class="note">Assets must equal Liabilities + Equity. Current earnings are this period\'s Profit &amp; Loss carried into equity until a year-end close posts them to Retained Earnings.</p>';
  }

  // ---- Documents (attachments to journal entries) ----------------------------
  // Attachments reuse the control-plane 'nation-docs' storage bucket under a
  // bookkeeping/<entryId>/ prefix; the path + name ride the journal entry.
  function _safeName(n){ return String(n || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 120); }
  async function bkUpload(path, file){
    var r = await K().afetch(K().STORE + '/object/' + K().DOC_BUCKET + '/' + encodeURI(path), {
      method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream' }, body: file });
    if (!r.ok){ var t = ''; try { t = await r.text(); } catch(e){} throw new Error('Upload failed: ' + t.slice(0, 120)); }
    return true;
  }
  async function bkOpenDoc(path){
    var r = await K().afetch(K().STORE + '/object/sign/' + K().DOC_BUCKET + '/' + encodeURI(path), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 3600 }) });
    var s = null; if (r.ok){ var d = {}; try { d = await r.json(); } catch(e){} s = (d && d.signedURL) ? (K().STORE + d.signedURL) : null; }
    if (s) window.open(s, '_blank', 'noopener'); else K().dlgAlert('Could not open the document.');
  }

  // ---- AI document reading (platform-finance-ocr) ----------------------------
  function fileToPayload(file, cb, onerr){
    try {
      var rd = new FileReader();
      rd.onload = function(){ var s = String(rd.result || ''); var i = s.indexOf(','); cb({ name: file.name, contentType: file.type || '', dataBase64: i >= 0 ? s.slice(i + 1) : s }); };
      rd.onerror = function(){ if (onerr) onerr(); };
      rd.readAsDataURL(file);
    } catch (e){ if (onerr) onerr(); }
  }
  async function ocr(kind, payload){
    var r = await K().afetch(K().PBASE + '/functions/v1/platform-finance-ocr', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(Object.assign({ kind: kind }, payload)) });
    var d = {}; try { d = await r.json(); } catch(e){}
    if (!r.ok || (d && d.error)) throw new Error((d && d.error) || ('Could not read the document (' + r.status + ').'));
    return d;
  }

  // Drag & drop zone wrapping a hidden file input. Clicking opens the native
  // picker (label); dropping is handled by the delegated listeners below. The
  // input carries the data-act so the existing change handler routes it.
  function dropHtml(act, title, accept, compact){
    return '<label class="bk-drop' + (compact ? ' compact' : '') + '">'
      + '<input type="file" accept="' + accept + '" data-act="' + act + '"/>'
      + '<span class="ic">↑</span><span class="t">' + esc(title) + '</span>'
      + '<span class="s">Drag &amp; drop a file here, or click to choose</span></label>';
  }

  // ---- Scan invoice ----------------------------------------------------------
  function viewScan(){
    return '<div class="bk-card"><div class="bk-card-h"><div><h3>Scan an invoice</h3><p class="sub">Upload a photo or PDF of a bill. AI reads the vendor, date, amount and HST, suggests the expense account, and opens a pre-filled entry with the file attached for you to confirm.</p></div></div>'
      + '<div style="padding:16px">' + dropHtml('bk-scan-file', 'Upload a bill to scan', 'image/*,application/pdf')
      + '<div id="bk-scan-status" class="note"></div></div></div>'
      + '<p class="note">Nothing is posted until you review the pre-filled entry and click Post. The uploaded file is attached to that entry.</p>';
  }
  function _bkScan(file){
    if (!file) return;
    var st = document.getElementById('bk-scan-status');
    if (st) st.textContent = 'Reading the bill...';
    fileToPayload(file, async function(payload){
      try {
        var d = await ocr('invoice', { file: payload, accounts: liveAccounts(['expense']).map(function(a){ return { code: a.code, name: a.name }; }) });
        var sub = num(d.subtotal), hstV = num(d.hst), tot = num(d.total);
        var catOk = d.suggested_code && acctByCode(d.suggested_code) && acctByCode(d.suggested_code).type === 'expense';
        var prefill = { date: d.invoice_date || today(), cat: catOk ? d.suggested_code : '5090',
                        ref: d.vendor || '', memo: d.description || d.vendor || '', attachFile: file };
        if (hstV > 0 && sub > 0){ prefill.amount = sub; prefill.hst = 'add'; prefill.rate = Math.round(hstV / sub * 1000) / 10; }
        else if (tot > 0){ prefill.amount = tot; prefill.hst = 'none'; }
        else if (sub > 0){ prefill.amount = sub; prefill.hst = 'none'; }
        if (st) st.textContent = '';
        openIncomeExpense('expense', prefill);
      } catch (e){ if (st) st.innerHTML = '<span class="bad">' + esc(String(e && e.message || e)) + '</span>'; }
    }, function(){ if (st) st.innerHTML = '<span class="bad">Could not read the file.</span>'; });
  }

  // ---- Reconcile (bank statement) --------------------------------------------
  function _daysApart(a, b){ if (!a || !b) return 999; var da = new Date(a + 'T00:00:00Z'), db = new Date(b + 'T00:00:00Z'); return Math.abs((da - db) / 86400000); }
  function _bkBank(file){
    if (!file) return;
    var st = document.getElementById('bk-bank-status');
    if (st) st.textContent = 'Reading the statement...';
    fileToPayload(file, async function(payload){
      try { var d = await ocr('bank', { file: payload }); S.bank = d; await window.renderBookkeeping(); }
      catch (e){ if (st) st.innerHTML = '<span class="bad">' + esc(String(e && e.message || e)) + '</span>'; }
    }, function(){ if (st) st.innerHTML = '<span class="bad">Could not read the file.</span>'; });
  }
  function _bankCodes(){ var m = {}; S.accounts.forEach(function(a){ if (a.subtype === 'bank') m[a.code] = true; }); return m; }
  function _bankEffect(e, codes){ var s = 0; (e.lines || []).forEach(function(l){ if (codes[l.account_code]) s += num(l.debit) - num(l.credit); }); return r2(s); }
  function viewReconcile(){
    if (!S.bank){
      return '<div class="bk-card"><div class="bk-card-h"><div><h3>Bank reconciliation</h3><p class="sub">Upload a bank statement (PDF or image). AI reads every line; we match them to your journal entries and flag anything missing, so the bank balance agrees to the books.</p></div></div>'
        + '<div style="padding:16px">' + dropHtml('bk-bank-file', 'Upload a bank statement', 'application/pdf,image/*') + '<div id="bk-bank-status" class="note"></div></div></div>';
    }
    var bank = S.bank, codes = _bankCodes();
    var bookEntries = S.entries.filter(function(e){ return !e.void && (e.lines || []).some(function(l){ return codes[l.account_code]; }); });
    var used = {}, matchMap = [];
    (bank.transactions || []).forEach(function(t){
      var m = null;
      for (var i = 0; i < bookEntries.length; i++){ var e = bookEntries[i]; if (used[e.id]) continue; if (Math.abs(_bankEffect(e, codes) - num(t.amount)) < 0.005 && _daysApart(e.entry_date, t.date) <= 9){ m = e; used[e.id] = true; break; } }
      matchMap.push(m);
    });
    var cleared = 0; S.entries.forEach(function(e){ if (!e.void && e.reconciled && (!bank.period_end || e.entry_date <= bank.period_end)) cleared += _bankEffect(e, codes); });
    cleared = r2(cleared);
    var ending = bank.ending_balance == null ? null : r2(num(bank.ending_balance));
    var diff = ending == null ? null : r2(ending - cleared);
    var nUn = 0;
    var rows = (bank.transactions || []).map(function(t, idx){
      var e = matchMap[idx], right;
      if (e){
        right = '<label style="display:flex;gap:6px;align-items:center;justify-content:flex-end;font-size:12px">'
          + '<input type="checkbox" class="bk-rc" data-id="' + esc(e.id) + '"' + (e.reconciled ? ' checked disabled' : ' checked') + ' style="width:auto"/> '
          + esc((e.memo || '(entry)').slice(0, 40)) + (e.reconciled ? ' <span class="ok">cleared</span>' : '') + '</label>';
      } else {
        nUn++;
        right = '<button class="btn sm ghost" type="button" data-act="bk-recon-add" data-amt="' + esc(t.amount) + '" data-date="' + esc(t.date || '') + '" data-desc="' + esc(t.description || '') + '">+ Add entry</button>';
      }
      return '<tr><td class="muted" style="white-space:nowrap">' + esc(t.date || '') + '</td><td>' + esc(t.description || '') + '</td><td class="num ' + (num(t.amount) < 0 ? 'bad' : 'ok') + '">' + money(t.amount) + '</td><td class="right">' + right + '</td></tr>';
    }).join('');
    var h = '<div class="bk-bar"><div class="btns"><button class="btn sm" type="button" data-act="bk-recon-reconcile">&#10003; Mark cleared as reconciled</button><button class="btn sm ghost" type="button" data-act="bk-recon-clear">Upload a different statement</button></div></div>';
    h += '<div class="bk-kpis">'
      + kpi('Statement period', (bank.period_start || '?') + ' to ' + (bank.period_end || '?'), (bank.transactions || []).length + ' transactions')
      + kpi('Statement ending', ending == null ? '—' : money(ending), 'Per the bank')
      + kpi('Cleared in books', money(cleared), 'Reconciled bank entries')
      + kpi('Difference', diff == null ? '—' : money(diff), (diff != null && Math.abs(diff) < 0.005) ? 'Reconciled' : 'Not yet reconciled')
      + '</div>';
    h += '<div class="bk-card"><div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Description</th><th class="num">Amount</th><th class="right">Match in your books</th></tr></thead><tbody>'
      + (rows || '<tr><td colspan="4"><div class="empty">No transactions read from the statement.</div></td></tr>')
      + '</tbody></table></div></div>';
    if (nUn) h += '<p class="note">' + nUn + ' statement line' + (nUn === 1 ? '' : 's') + ' had no matching entry — use "+ Add entry" to record them, then they match automatically.</p>';
    return h;
  }
  async function reconcileCleared(){
    var ids = [];
    Array.prototype.forEach.call(document.querySelectorAll('#bk-root .bk-rc'), function(b){ if (b.checked && !b.disabled) ids.push(b.getAttribute('data-id')); });
    if (!ids.length){ await K().dlgAlert('Nothing new to reconcile.'); return; }
    var on = (S.bank && S.bank.period_end) || today();
    for (var i = 0; i < ids.length; i++){ await K().api('PATCH', '/ps_journal_entries?id=eq.' + encodeURIComponent(ids[i]), { reconciled: true, reconciled_on: on }, 'return=minimal'); }
    await window.renderBookkeeping(true);
  }
  function reconAdd(amt, date, desc){
    var a = num(amt);
    openIncomeExpense(a >= 0 ? 'income' : 'expense', { date: date || today(), amount: Math.abs(a), memo: desc || '', hst: 'none' });
  }

  // ---- Income from invoices --------------------------------------------------
  async function loadInvoices(){
    if (S.invoices) return;
    try {
      var r = await K().api('GET', '/nation_invoices?select=number,subdomain,total,amount_paid,tax,subtotal,discount,status,issue_date,paid_date,currency,line_items&order=issue_date.desc');
      S.invoices = r.ok ? (await r.json()) : [];
    } catch (e){ S.invoices = []; }
  }
  function classifyIncome(desc){
    var d = String(desc || '').toLowerCase();
    if (/subscription|per-home|per home|flat plan/.test(d)) return '4000';
    if (/setup|onboard|implementation/.test(d)) return '4010';
    if (/\bai\b|assistant|sms|text|add-?on/.test(d)) return '4020';
    if (/consult|advisory|travel|mileage|per diem|professional|time|hour/.test(d)) return '4030';
    return '4090';
  }
  function invByNumber(n){ return (S.invoices || []).filter(function(x){ return String(x.number) === String(n); })[0]; }
  function alreadyImported(n){ return S.entries.some(function(e){ return !e.void && e.source === 'invoice' && String(e.ref) === String(n); }); }
  function _incPaid(x){ var tot = num(x.total); return tot > 0 && num(x.amount_paid) >= tot - 0.005; }
  async function importInvoice(n){
    var inv = invByNumber(n); if (!inv) throw new Error('Invoice not found.');
    if (alreadyImported(n)) return;
    var total = r2(num(inv.total)), tax = r2(num(inv.tax));
    if (total <= 0) throw new Error('Invoice ' + n + ' has no total.');
    var netIncome = r2(total - tax);
    var buckets = {}, subAll = 0;
    (inv.line_items || []).forEach(function(l){
      var amt = (num(l.qty) || 0) * (num(l.unit_price) || 0); if (!amt) return;
      var code = l.interest ? '4090' : classifyIncome(l.description || l.desc || '');
      if (!acctByCode(code)) code = '4090';
      buckets[code] = (buckets[code] || 0) + amt; subAll += amt;
    });
    var codes = Object.keys(buckets);
    if (!codes.length || subAll <= 0){ codes = ['4000']; buckets['4000'] = 1; subAll = 1; }
    var deposit = acctByCode('1000') ? '1000' : (cashFallback() || '1000');
    var lines = [{ account_code: deposit, debit: total, credit: 0 }], allocated = 0;
    codes.forEach(function(code, idx){
      var share = (idx === codes.length - 1) ? r2(netIncome - allocated) : r2(netIncome * buckets[code] / subAll);
      allocated = r2(allocated + share);
      if (share) lines.push({ account_code: acctByCode(code) ? code : '4090', debit: 0, credit: share });
    });
    if (tax > 0) lines.push({ account_code: acctByCode('2100') ? '2100' : '4090', debit: 0, credit: tax });
    await postEntry({ entry_date: String(inv.paid_date || inv.issue_date || today()).slice(0, 10),
      memo: 'Invoice ' + inv.number + (inv.subdomain ? ' - ' + inv.subdomain : ''), source: 'invoice', ref: String(inv.number) }, lines);
  }
  function cashFallback(){ var a = S.accounts.filter(function(x){ return x.type === 'asset' && !x.archived; })[0]; return a ? a.code : null; }
  async function importAllInvoices(){
    var invs = (S.invoices || []).filter(function(x){ return _incPaid(x) && !alreadyImported(x.number); });
    if (!invs.length){ await K().dlgAlert('Nothing new to import.'); return; }
    var n = 0; for (var i = 0; i < invs.length; i++){ try { await importInvoice(invs[i].number); n++; } catch(e){} }
    await window.renderBookkeeping(true);
    await K().dlgAlert('Imported ' + n + ' invoice' + (n === 1 ? '' : 's') + ' as income.');
  }
  function viewIncome(){
    var invs = (S.invoices || []).filter(_incPaid);
    var anyNew = invs.some(function(x){ return !alreadyImported(x.number); });
    var h = '<div class="bk-bar"><div class="btns">' + (anyNew ? '<button class="btn sm" type="button" data-act="bk-inc-import-all">Import all</button>' : '') + '</div>'
      + '<span class="sp"></span><span class="note" style="margin:0">Fully-paid nation invoices become income, split by type (subscription / setup / add-ons / consulting), HST to GST/HST Payable.</span></div>';
    h += '<div class="bk-card"><div class="tbl-wrap"><table><thead><tr><th>Invoice</th><th>Nation</th><th>Paid</th><th class="num">Total</th><th class="right"></th></tr></thead><tbody>';
    if (!invs.length){ h += '<tr><td colspan="5"><div class="empty">No fully-paid invoices found.</div></td></tr>'; }
    else invs.forEach(function(x){
      var done = alreadyImported(x.number);
      h += '<tr><td class="acode">' + esc(x.number) + '</td><td>' + esc(x.subdomain || '') + '</td>'
        + '<td class="muted">' + esc(String(x.paid_date || x.issue_date || '').slice(0, 10)) + '</td>'
        + '<td class="num">' + money(x.total) + '</td>'
        + '<td class="right">' + (done ? '<span class="pill income">Imported</span>' : '<button class="btn sm" type="button" data-act="bk-inc-import" data-num="' + esc(x.number) + '">Import</button>') + '</td></tr>';
    });
    h += '</tbody></table></div></div>';
    return h;
  }

  // ---- Posting ---------------------------------------------------------------
  // lines: [{account_code, debit, credit, line_memo}]. Validates balance, then
  // inserts the entry and its lines (lines carry account_id resolved from code).
  async function postEntry(entry, lines, attachFile){
    var td = 0, tc = 0;
    lines = lines.filter(function(l){ return num(l.debit) > 0 || num(l.credit) > 0; });
    lines.forEach(function(l){ td += num(l.debit); tc += num(l.credit); });
    if (lines.length < 2) throw new Error('An entry needs at least two lines.');
    if (r2(td) <= 0) throw new Error('Enter an amount.');
    if (Math.abs(r2(td) - r2(tc)) >= 0.005) throw new Error('Debits (' + money(td) + ') must equal credits (' + money(tc) + ').');
    var eBody = { entry_date: entry.entry_date || today(), memo: entry.memo || null, source: entry.source || 'manual', ref: entry.ref || null, created_by: K().jwtEmail() };
    if (entry.tax_treatment) eBody.tax_treatment = entry.tax_treatment;
    var er = await K().api('POST', '/ps_journal_entries', eBody, 'return=representation');
    if (!er.ok && eBody.tax_treatment){
      // The tax_treatment column may not be migrated yet - degrade gracefully.
      var t0 = ''; try { t0 = await er.text(); } catch(e){}
      if (/tax_treatment/.test(t0)){ delete eBody.tax_treatment; er = await K().api('POST', '/ps_journal_entries', eBody, 'return=representation'); }
    }
    if (!er.ok) throw new Error('Could not save the entry (' + er.status + ').');
    var saved = (await er.json())[0];
    var lBody = lines.map(function(l, i){
      var a = acctByCode(l.account_code);
      return { entry_id: saved.id, account_id: a ? a.id : null, account_code: l.account_code,
               debit: r2(num(l.debit)), credit: r2(num(l.credit)), line_memo: l.line_memo || null, sort: i };
    });
    var lr = await K().api('POST', '/ps_journal_lines', lBody, 'return=minimal');
    if (!lr.ok){ await K().api('DELETE', '/ps_journal_entries?id=eq.' + encodeURIComponent(saved.id), null, 'return=minimal'); throw new Error('Could not save the lines (' + lr.status + ').'); }
    if (attachFile){
      try {
        var apath = 'bookkeeping/' + saved.id + '/' + _safeName(attachFile.name);
        await bkUpload(apath, attachFile);
        await K().api('PATCH', '/ps_journal_entries?id=eq.' + encodeURIComponent(saved.id), { attachment_path: apath, attachment_name: attachFile.name }, 'return=minimal');
      } catch (e){ console.warn('[bk] attachment upload failed', e); }
    }
    S.loaded = false;
    return saved;
  }

  // ---- Guided-entry modal ----------------------------------------------------
  function closeModal(){ var ov = document.getElementById('bk-ov'); if (ov && ov.parentNode) ov.parentNode.removeChild(ov); }
  function openModal(title, bodyHtml, footHtml){
    closeModal();
    var ov = document.createElement('div'); ov.className = 'bk-ov'; ov.id = 'bk-ov';
    ov.innerHTML = '<div class="bk-modal"><div class="bk-modal-hd"><span class="dot"></span>' + esc(title)
      + '<button type="button" class="x" id="bk-x" aria-label="Close">&times;</button></div>'
      + '<div class="bk-modal-bd">' + bodyHtml + '</div>'
      + '<div class="bk-modal-ft">' + footHtml + '</div></div>';
    document.body.appendChild(ov);
    ov.addEventListener('click', function(e){ if (e.target === ov) closeModal(); });
    var x = document.getElementById('bk-x'); if (x) x.onclick = closeModal;
    return ov;
  }
  function acctOptions(types, selCode){
    return liveAccounts(types).map(function(a){
      return '<option value="' + esc(a.code) + '"' + (a.code === selCode ? ' selected' : '') + '>' + esc(a.code + ' - ' + a.name) + '</option>';
    }).join('');
  }
  // HST split from an amount. treatment: 'none' | 'incl' | 'add'. Returns {net,hst,total}.
  function hstSplit(amount, treatment, rate){
    var amt = num(amount), rt = num(rate) / 100;
    if (treatment === 'incl' && rt > 0){ var net = r2(amt / (1 + rt)); return { net: net, hst: r2(amt - net), total: r2(amt) }; }
    if (treatment === 'add' && rt > 0){ var hst = r2(amt * rt); return { net: r2(amt), hst: hst, total: r2(amt + hst) }; }
    return { net: r2(amt), hst: 0, total: r2(amt) };
  }
  // CRA HST treatments. taxable_* compute HST; zero-rated / exempt / out-of-scope
  // carry no tax but are recorded so the GST/HST return can tell them apart
  // (zero-rated and exempt are still reported supplies; out-of-scope is not).
  var TAX_TREATMENTS = [
    ['taxable_add',  'Taxable - add HST'],
    ['taxable_incl', 'Taxable - HST included'],
    ['zero_rated',   'Zero-rated (0%)'],
    ['exempt',       'Exempt'],
    ['out_of_scope', 'Out of scope / No HST']
  ];
  function taxModeFor(t){ return t === 'taxable_incl' ? 'incl' : (t === 'taxable_add' ? 'add' : 'none'); }
  function taxTreatmentLabel(t){ for (var i = 0; i < TAX_TREATMENTS.length; i++){ if (TAX_TREATMENTS[i][0] === t) return TAX_TREATMENTS[i][1]; } return t ? t : 'No HST'; }
  // Legacy prefill values (from scan / reconcile) mapped to treatment keys.
  function _treatFromLegacy(v){ return v === 'add' ? 'taxable_add' : (v === 'incl' ? 'taxable_incl' : (v === 'none' ? 'out_of_scope' : v)); }

  // Income / Expense share one form shape (deposit-to vs paid-from, income vs
  // expense account). kind: 'income' | 'expense'.
  function openIncomeExpense(kind, prefill){
    prefill = prefill || {};
    var isInc = kind === 'income';
    var rate = defaultHstRate();
    var assetTypes = ['asset', 'liability'];
    var cashLabel = isInc ? 'Deposit to' : 'Pay from';
    var cashDefault = '1000';
    var catLabel = isInc ? 'Income account' : 'Expense account';
    var catDefault = isInc ? '4000' : '5090';
    var body =
      '<div class="bk-grid2">'
      + '<div><label>Date</label><input type="date" id="bk-f-date" value="' + esc(today()) + '"/></div>'
      + '<div><label>' + esc(cashLabel) + '</label><select id="bk-f-cash">' + acctOptions(assetTypes, cashDefault) + '</select></div>'
      + '<div class="full"><label>' + esc(catLabel) + '</label><select id="bk-f-cat">' + acctOptions([isInc ? 'income' : 'expense'], catDefault) + '</select></div>'
      + '<div><label>Amount</label><input type="number" step="0.01" id="bk-f-amt" placeholder="0.00"/></div>'
      + '<div><label>HST treatment</label><select id="bk-f-hst">' + TAX_TREATMENTS.map(function(t){ return '<option value="' + t[0] + '"' + (t[0] === 'out_of_scope' ? ' selected' : '') + '>' + esc(t[1]) + '</option>'; }).join('') + '</select></div>'
      + '<div><label>HST rate (%)</label><input type="number" step="0.01" id="bk-f-rate" value="' + esc(rate) + '"/></div>'
      + '<div><label>Reference</label><input type="text" id="bk-f-ref" placeholder="' + (isInc ? 'Invoice no.' : 'Vendor / cheque no.') + '"/></div>'
      + '<div class="full"><label>Memo</label><input type="text" id="bk-f-memo" placeholder="' + (isInc ? 'e.g. Subscription - Example Nation' : 'e.g. Supabase hosting - June') + '"/></div>'
      + '<div class="full"><label>Attach invoice / receipt <span style="font-weight:400;text-transform:none;letter-spacing:0;color:var(--muted)">(optional - PDF or image)</span></label><label class="bk-drop compact"><input type="file" id="bk-f-doc" accept="image/*,application/pdf"/><span class="ic">↑</span><span class="t">Attach a file</span><span class="s">Drag &amp; drop or click to choose</span></label><div id="bk-f-doc-name" class="muted" style="font-size:12px;margin-top:4px"></div></div>'
      + '</div>'
      + '<div class="bk-prev" id="bk-prev"></div>'
      + '<div class="note" id="bk-me-note" style="margin-top:8px"></div>'
      + '<div class="bk-err" id="bk-err"></div>';
    var foot = '<span class="sp"></span><button class="btn ghost" type="button" id="bk-cancel">Cancel</button><button class="btn" type="button" id="bk-save">Post entry</button>';
    openModal(isInc ? 'Record income' : 'Record expense', body, foot);
    var attachFile = null;
    (function applyPrefill(){
      function sv(id, val){ if (val == null || val === '') return; var el = document.getElementById(id); if (el) el.value = val; }
      sv('bk-f-date', prefill.date); sv('bk-f-cash', prefill.cash); sv('bk-f-cat', prefill.cat);
      sv('bk-f-amt', prefill.amount); sv('bk-f-hst', _treatFromLegacy(prefill.hst)); sv('bk-f-rate', prefill.rate);
      sv('bk-f-ref', prefill.ref); sv('bk-f-memo', prefill.memo);
      if (prefill.attachFile){ attachFile = prefill.attachFile; var nm = document.getElementById('bk-f-doc-name'); if (nm) nm.textContent = 'Attached: ' + prefill.attachFile.name + ' (from scan)'; }
      var fi = document.getElementById('bk-f-doc');
      if (fi) fi.onchange = function(){ if (this.files && this.files[0]){ attachFile = this.files[0]; var n2 = document.getElementById('bk-f-doc-name'); if (n2) n2.textContent = 'Attached: ' + attachFile.name; } };
    })();

    function current(){
      var amt = num(document.getElementById('bk-f-amt').value);
      var treat = document.getElementById('bk-f-hst').value;
      var rt = num(document.getElementById('bk-f-rate').value);
      var cashCode = document.getElementById('bk-f-cash').value;
      var catCode = document.getElementById('bk-f-cat').value;
      var sp = hstSplit(amt, taxModeFor(treat), rt);
      var lines;
      if (isInc){
        lines = [{ account_code: cashCode, debit: sp.total, credit: 0 },
                 { account_code: catCode, debit: 0, credit: sp.net }];
        if (sp.hst > 0) lines.push({ account_code: '2100', debit: 0, credit: sp.hst });
      } else {
        var cat = acctByCode(catCode);
        var isME = !!(cat && cat.subtype === 'meals_entertainment');
        if (isME){
          // CRA 50% meals & entertainment rule (ITA s.67.1): half the net is
          // deductible, the other half plus the non-claimable half of the HST
          // is non-deductible, and only 50% of the HST is an input tax credit.
          var ded = r2(sp.net * 0.5), nondedNet = r2(sp.net - ded);
          var itc = r2(sp.hst * 0.5), nondedHst = r2(sp.hst - itc);
          var nondedCode = acctByCode('5036') ? '5036' : catCode;
          lines = [{ account_code: catCode, debit: ded, credit: 0 }];
          if (nondedNet + nondedHst > 0) lines.push({ account_code: nondedCode, debit: r2(nondedNet + nondedHst), credit: 0 });
          if (itc > 0) lines.push({ account_code: '2100', debit: itc, credit: 0 });
          lines.push({ account_code: cashCode, debit: 0, credit: sp.total });
          return { sp: sp, lines: lines, me: true, treatment: treat };
        }
        lines = [{ account_code: catCode, debit: sp.net, credit: 0 }];
        if (sp.hst > 0) lines.push({ account_code: '2100', debit: sp.hst, credit: 0 });
        lines.push({ account_code: cashCode, debit: 0, credit: sp.total });
      }
      return { sp: sp, lines: lines, me: false, treatment: treat };
    }
    function recalc(){
      var c = current();
      var rows = c.lines.map(function(l){
        var a = acctByCode(l.account_code);
        var side = num(l.debit) > 0 ? money(l.debit) : '';
        var cside = num(l.credit) > 0 ? money(l.credit) : '';
        return '<tr><td>' + esc(l.account_code + ' - ' + (a ? a.name : '')) + '</td><td class="num">' + side + '</td><td class="num">' + cside + '</td></tr>';
      }).join('');
      var taxable = (c.treatment === 'taxable_incl' || c.treatment === 'taxable_add');
      var rateEl = document.getElementById('bk-f-rate'); if (rateEl){ rateEl.disabled = !taxable; rateEl.style.opacity = taxable ? '' : '0.45'; }
      document.getElementById('bk-prev').innerHTML =
        '<div class="bk-prev-h"><span>Journal preview (double-entry)</span><span>' + esc(taxTreatmentLabel(c.treatment)) + (c.sp.hst > 0 ? ' &middot; HST ' + money(c.sp.hst) : '') + '</span></div>'
        + '<table><thead style="display:none"></thead><tbody>'
        + '<tr class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:.4px"><td>Account</td><td class="num">Debit</td><td class="num">Credit</td></tr>'
        + rows + '</tbody></table>'
        + '<div class="bal"><span>Total</span><span>' + money(c.sp.total) + '</span></div>';
      var meNote = document.getElementById('bk-me-note');
      if (meNote) meNote.innerHTML = c.me
        ? '<span class="ok">CRA 50% meals &amp; entertainment rule applied</span> &mdash; half the cost is deductible, the other half (and half the HST) is recorded as non-deductible, and only 50% of the HST is claimed as an input tax credit.'
        : '';
    }
    ['bk-f-amt', 'bk-f-hst', 'bk-f-rate', 'bk-f-cash', 'bk-f-cat'].forEach(function(id){
      var el = document.getElementById(id); if (el){ el.oninput = recalc; el.onchange = recalc; }
    });
    recalc();
    document.getElementById('bk-cancel').onclick = closeModal;
    document.getElementById('bk-save').onclick = async function(){
      var err = document.getElementById('bk-err'); err.textContent = '';
      var c = current();
      if (c.sp.total <= 0){ err.textContent = 'Enter an amount.'; return; }
      rememberHstRate(num(document.getElementById('bk-f-rate').value));
      this.disabled = true;
      try {
        await postEntry({
          entry_date: document.getElementById('bk-f-date').value || today(),
          memo: document.getElementById('bk-f-memo').value.trim(),
          ref: document.getElementById('bk-f-ref').value.trim(),
          source: kind, tax_treatment: c.treatment
        }, c.lines, attachFile);
        closeModal(); await window.renderBookkeeping(true);
      } catch (e){ err.textContent = String(e && e.message || e); this.disabled = false; }
    };
  }

  function openTransfer(){
    var body =
      '<div class="bk-grid2">'
      + '<div><label>Date</label><input type="date" id="bk-f-date" value="' + esc(today()) + '"/></div>'
      + '<div><label>Amount</label><input type="number" step="0.01" id="bk-f-amt" placeholder="0.00"/></div>'
      + '<div><label>From account</label><select id="bk-f-from">' + acctOptions(null, '1000') + '</select></div>'
      + '<div><label>To account</label><select id="bk-f-to">' + acctOptions(null, '2200') + '</select></div>'
      + '<div class="full"><label>Memo</label><input type="text" id="bk-f-memo" placeholder="e.g. Owner contribution / loan repayment / move between accounts"/></div>'
      + '</div>'
      + '<p class="note">A plain movement of money: the <b>To</b> account is debited and the <b>From</b> account credited. Use it for owner contributions (From Bank / To Share Capital or Shareholder Loan), draws, loan repayments, or moving between bank accounts.</p>'
      + '<div class="bk-err" id="bk-err"></div>';
    var foot = '<span class="sp"></span><button class="btn ghost" type="button" id="bk-cancel">Cancel</button><button class="btn" type="button" id="bk-save">Post transfer</button>';
    openModal('Transfer / move money', body, foot);
    document.getElementById('bk-cancel').onclick = closeModal;
    document.getElementById('bk-save').onclick = async function(){
      var err = document.getElementById('bk-err'); err.textContent = '';
      var amt = num(document.getElementById('bk-f-amt').value);
      var from = document.getElementById('bk-f-from').value, to = document.getElementById('bk-f-to').value;
      if (amt <= 0){ err.textContent = 'Enter an amount.'; return; }
      if (from === to){ err.textContent = 'Pick two different accounts.'; return; }
      this.disabled = true;
      try {
        await postEntry({
          entry_date: document.getElementById('bk-f-date').value || today(),
          memo: document.getElementById('bk-f-memo').value.trim(), source: 'transfer'
        }, [{ account_code: to, debit: amt, credit: 0 }, { account_code: from, debit: 0, credit: amt }]);
        closeModal(); await window.renderBookkeeping(true);
      } catch (e){ err.textContent = String(e && e.message || e); this.disabled = false; }
    };
  }

  // General journal editor. With no argument it posts a NEW entry; passed an
  // existing entry (from the detail popup's Edit button) it pre-fills and
  // updates that entry in place.
  function openGeneralJournal(edit){
    var isEdit = !!(edit && edit.id);
    var body =
      '<div class="bk-grid2">'
      + '<div><label>Date</label><input type="date" id="bk-f-date" value="' + esc(isEdit ? (edit.entry_date || today()) : today()) + '"/></div>'
      + '<div><label>Reference</label><input type="text" id="bk-f-ref" value="' + esc(isEdit ? (edit.ref || '') : '') + '" placeholder="optional"/></div>'
      + '<div class="full"><label>Memo</label><input type="text" id="bk-f-memo" value="' + esc(isEdit ? (edit.memo || '') : '') + '" placeholder="What is this entry for?"/></div>'
      + '</div>'
      + (isEdit ? '<p class="note" style="margin-top:8px">Editing a posted entry. If it was reconciled to a bank statement, that will be cleared so you can re-match it.</p>' : '')
      + '<label style="margin-top:14px">Lines</label><div id="bk-jl"></div>'
      + '<button class="btn sm ghost" type="button" id="bk-jl-add" style="margin-top:8px">+ Add line</button>'
      + '<div class="bal" style="display:flex;justify-content:space-between;margin-top:12px;font-weight:700;font-size:13px"><span id="bk-jl-dr">Debits 0.00</span><span id="bk-jl-cr">Credits 0.00</span></div>'
      + '<div class="bk-err" id="bk-err"></div>';
    var foot = '<span class="sp"></span><button class="btn ghost" type="button" id="bk-cancel">Cancel</button><button class="btn" type="button" id="bk-save">' + (isEdit ? 'Save changes' : 'Post entry') + '</button>';
    openModal(isEdit ? 'Edit journal entry' : 'General journal entry', body, foot);
    var wrap = document.getElementById('bk-jl');
    function addRow(code, dr, cr){
      var row = document.createElement('div'); row.className = 'bk-jl-row';
      row.innerHTML = '<select class="jl-acct">' + acctOptions(null, code || '') + '</select>'
        + '<input class="jl-dr" type="number" step="0.01" placeholder="Debit" value="' + esc(dr != null && dr !== '' ? dr : '') + '"/>'
        + '<input class="jl-cr" type="number" step="0.01" placeholder="Credit" value="' + esc(cr != null && cr !== '' ? cr : '') + '"/>'
        + '<button class="bk-jl-rm" type="button" title="Remove">&times;</button>';
      wrap.appendChild(row);
      row.querySelector('.bk-jl-rm').onclick = function(){ row.parentNode.removeChild(row); recalc(); };
      row.querySelector('.jl-dr').oninput = recalc; row.querySelector('.jl-cr').oninput = recalc;
    }
    function recalc(){
      var dr = 0, cr = 0;
      Array.prototype.forEach.call(wrap.querySelectorAll('.bk-jl-row'), function(r){
        dr += num(r.querySelector('.jl-dr').value); cr += num(r.querySelector('.jl-cr').value);
      });
      var bal = Math.abs(r2(dr) - r2(cr)) < 0.005 && dr > 0;
      document.getElementById('bk-jl-dr').textContent = 'Debits ' + money(dr);
      document.getElementById('bk-jl-cr').innerHTML = 'Credits ' + money(cr) + (bal ? ' <span class="ok">balanced</span>' : '');
    }
    if (isEdit && (edit.lines || []).length){
      (edit.lines || []).forEach(function(l){ addRow(l.account_code, num(l.debit) > 0 ? num(l.debit) : '', num(l.credit) > 0 ? num(l.credit) : ''); });
    } else { addRow(); addRow(); }
    recalc();
    document.getElementById('bk-jl-add').onclick = function(){ addRow(); };
    document.getElementById('bk-cancel').onclick = closeModal;
    document.getElementById('bk-save').onclick = async function(){
      var err = document.getElementById('bk-err'); err.textContent = '';
      var lines = [];
      Array.prototype.forEach.call(wrap.querySelectorAll('.bk-jl-row'), function(r){
        lines.push({ account_code: r.querySelector('.jl-acct').value, debit: num(r.querySelector('.jl-dr').value), credit: num(r.querySelector('.jl-cr').value) });
      });
      var fields = { entry_date: document.getElementById('bk-f-date').value || today(),
                     memo: document.getElementById('bk-f-memo').value.trim(),
                     ref: document.getElementById('bk-f-ref').value.trim() };
      this.disabled = true;
      try {
        if (isEdit) await updateEntry(edit.id, fields, lines);
        else await postEntry({ entry_date: fields.entry_date, memo: fields.memo, ref: fields.ref, source: 'manual' }, lines);
        closeModal(); await window.renderBookkeeping(true);
      } catch (e){ err.textContent = String(e && e.message || e); this.disabled = false; }
    };
  }

  // Update an existing entry: validate balance, PATCH the entry fields (clearing
  // the reconciled flag since amounts may have changed), then replace its lines.
  async function updateEntry(id, fields, lines){
    var td = 0, tc = 0;
    lines = lines.filter(function(l){ return num(l.debit) > 0 || num(l.credit) > 0; });
    lines.forEach(function(l){ td += num(l.debit); tc += num(l.credit); });
    if (lines.length < 2) throw new Error('An entry needs at least two lines.');
    if (r2(td) <= 0) throw new Error('Enter an amount.');
    if (Math.abs(r2(td) - r2(tc)) >= 0.005) throw new Error('Debits (' + money(td) + ') must equal credits (' + money(tc) + ').');
    var pe = await K().api('PATCH', '/ps_journal_entries?id=eq.' + encodeURIComponent(id),
      { entry_date: fields.entry_date || today(), memo: fields.memo || null, ref: fields.ref || null, reconciled: false, reconciled_on: null }, 'return=minimal');
    if (!pe.ok) throw new Error('Could not update the entry (' + pe.status + ').');
    var del = await K().api('DELETE', '/ps_journal_lines?entry_id=eq.' + encodeURIComponent(id), null, 'return=minimal');
    if (!del.ok) throw new Error('Could not update the lines (' + del.status + ').');
    var lBody = lines.map(function(l, i){ var a = acctByCode(l.account_code);
      return { entry_id: id, account_id: a ? a.id : null, account_code: l.account_code, debit: r2(num(l.debit)), credit: r2(num(l.credit)), line_memo: l.line_memo || null, sort: i }; });
    var ins = await K().api('POST', '/ps_journal_lines', lBody, 'return=minimal');
    if (!ins.ok) throw new Error('Could not save the lines (' + ins.status + ').');
    S.loaded = false;
  }

  // ---- View one entry (read-only detail) -------------------------------------
  function openEntry(id){
    var e = null; for (var i = 0; i < S.entries.length; i++){ if (S.entries[i].id === id){ e = S.entries[i]; break; } }
    if (!e) return;
    var rows = (e.lines || []).map(function(l){
      var a = acctByCode(l.account_code);
      return '<tr><td>' + esc(l.account_code + ' - ' + (a ? a.name : '')) + '</td>'
        + '<td class="num">' + (num(l.debit) > 0 ? money(l.debit) : '') + '</td>'
        + '<td class="num">' + (num(l.credit) > 0 ? money(l.credit) : '') + '</td></tr>';
    }).join('');
    var td = 0, tc = 0; (e.lines || []).forEach(function(l){ td += num(l.debit); tc += num(l.credit); });
    var body = '<p class="note" style="margin-top:0">' + esc(e.entry_date) + ' &middot; <span class="pill ' + esc(e.source || 'manual') + '">' + esc(e.source || 'manual') + '</span>' + (e.ref ? ' &middot; Ref: ' + esc(e.ref) : '') + (e.tax_treatment ? ' &middot; ' + esc(taxTreatmentLabel(e.tax_treatment)) : '') + '</p>'
      + '<p style="font-weight:700;margin:4px 0 0">' + esc(e.memo || '(no memo)') + '</p>'
      + '<div class="bk-prev" style="margin-top:12px"><table><tbody>'
      + '<tr class="muted" style="font-size:10px;text-transform:uppercase;letter-spacing:.4px"><td>Account</td><td class="num">Debit</td><td class="num">Credit</td></tr>'
      + rows + '</tbody></table><div class="bal"><span>Totals</span><span>' + money(td) + ' / ' + money(tc) + '</span></div></div>'
      + (e.attachment_path ? '<p class="note" style="margin-top:12px">&#128206; <button class="btn sm ghost" type="button" data-act="bk-view-doc" data-path="' + esc(e.attachment_path) + '">View attachment</button> <span class="muted">' + esc(e.attachment_name || '') + '</span></p>' : '')
      + '<div style="margin-top:14px"><label style="display:block;font-size:11px;font-weight:700;text-transform:uppercase;letter-spacing:.4px;color:var(--muted);margin-bottom:4px">Notes</label>'
      + '<textarea id="bk-note-txt" rows="3" placeholder="Add a note to this entry..." style="width:100%;box-sizing:border-box;resize:vertical;padding:9px 11px;border:1px solid var(--hair);border-radius:9px;font-family:inherit;font-size:14px;background:var(--surface);color:var(--ink)">' + esc(e.notes || '') + '</textarea>'
      + '<div style="margin-top:6px;display:flex;align-items:center;gap:10px"><button class="btn sm" type="button" id="bk-note-save">Save notes</button><span id="bk-note-msg" class="muted" style="font-size:12px"></span></div></div>';
    var foot = '<span class="sp"></span>'
      + (e.void
          ? '<button class="btn ghost" type="button" id="bk-unvoid2">Restore (unvoid)</button>'
          : '<button class="btn ghost" type="button" id="bk-edit2">Edit</button><button class="btn ghost" type="button" id="bk-void2">Void this entry</button>')
      + '<button class="btn" type="button" id="bk-close2">Close</button>';
    openModal(e.void ? 'Journal entry (voided)' : 'Journal entry', body, foot);
    document.getElementById('bk-close2').onclick = closeModal;
    var ed = document.getElementById('bk-edit2'); if (ed) ed.onclick = function(){ closeModal(); openGeneralJournal(e); };
    var v = document.getElementById('bk-void2'); if (v) v.onclick = function(){ closeModal(); voidEntry(e.id); };
    var uv = document.getElementById('bk-unvoid2'); if (uv) uv.onclick = function(){ closeModal(); unvoidEntry(e.id); };
    var ns = document.getElementById('bk-note-save');
    if (ns) ns.onclick = async function(){
      var msg = document.getElementById('bk-note-msg'); var val = (document.getElementById('bk-note-txt').value || '').trim();
      this.disabled = true; if (msg){ msg.textContent = 'Saving...'; msg.style.color = ''; }
      var r = await K().api('PATCH', '/ps_journal_entries?id=eq.' + encodeURIComponent(e.id), { notes: val || null }, 'return=minimal');
      this.disabled = false;
      if (r.ok){ e.notes = val; S.loaded = false; if (msg){ msg.textContent = 'Saved.'; msg.style.color = 'var(--ok)'; } }
      else {
        var t = ''; try { t = await r.text(); } catch(x){}
        if (msg){ msg.textContent = /notes/.test(t) ? 'Run bookkeeping.sql to enable notes.' : ('Could not save (' + r.status + ').'); msg.style.color = 'var(--danger)'; }
      }
    };
  }

  async function unvoidEntry(id){
    var ok = await K().dlgConfirm('Restore this entry? It will count in the reports and balances again.', { title: 'Restore entry', okText: 'Restore' });
    if (!ok) return;
    var r = await K().api('PATCH', '/ps_journal_entries?id=eq.' + encodeURIComponent(id), { void: false }, 'return=minimal');
    if (!r.ok){ await K().dlgAlert('Could not restore the entry (' + r.status + ').'); return; }
    await window.renderBookkeeping(true);
  }

  async function voidEntry(id){
    var ok = await K().dlgConfirm('Void this entry? It stays in the journal for the audit trail but is removed from the reports and balances.', { title: 'Void entry', okText: 'Void' });
    if (!ok) return;
    var r = await K().api('PATCH', '/ps_journal_entries?id=eq.' + encodeURIComponent(id), { void: true }, 'return=minimal');
    if (!r.ok){ await K().dlgAlert('Could not void the entry (' + r.status + ').'); return; }
    await window.renderBookkeeping(true);
  }

  // ---- Chart of accounts add/edit --------------------------------------------
  function openAccount(id){
    var a = id ? acct(id) : null;
    var TYPES = [['asset', 'Asset'], ['liability', 'Liability'], ['equity', 'Equity'], ['income', 'Income'], ['expense', 'Expense']];
    var body =
      '<div class="bk-grid2">'
      + '<div><label>Code</label><input type="text" id="bk-a-code" value="' + esc(a ? a.code : '') + '" placeholder="e.g. 5055"' + (a ? ' disabled' : '') + '/></div>'
      + '<div><label>Type</label><select id="bk-a-type"' + (a ? ' disabled' : '') + '>' + TYPES.map(function(t){ return '<option value="' + t[0] + '"' + (a && a.type === t[0] ? ' selected' : '') + '>' + t[1] + '</option>'; }).join('') + '</select></div>'
      + '<div class="full"><label>Account name</label><input type="text" id="bk-a-name" value="' + esc(a ? a.name : '') + '" placeholder="e.g. Meals & Entertainment"/></div>'
      + '<div><label>Normal balance</label><select id="bk-a-nb"><option value="debit"' + (a && a.normal_balance === 'debit' ? ' selected' : '') + '>Debit</option><option value="credit"' + (a && a.normal_balance === 'credit' ? ' selected' : '') + '>Credit</option></select></div>'
      + '<div><label>Options</label><label style="display:flex;gap:8px;align-items:center;font-size:13px;text-transform:none;letter-spacing:0;font-weight:600;color:var(--ink);margin-top:4px"><input type="checkbox" id="bk-a-contra" style="width:auto"' + (a && a.is_contra ? ' checked' : '') + '/> Contra account</label>'
      + (a ? '<label style="display:flex;gap:8px;align-items:center;font-size:13px;text-transform:none;letter-spacing:0;font-weight:600;color:var(--ink);margin-top:6px"><input type="checkbox" id="bk-a-arch" style="width:auto"' + (a.archived ? ' checked' : '') + '/> Archived (hidden from pickers)</label>' : '') + '</div>'
      + '</div>'
      + '<p class="note">Normal balance is the side that increases the account: Asset &amp; Expense are Debit; Liability, Equity &amp; Income are Credit. A contra account (e.g. Accumulated Depreciation, Owner Draws) flips its type\'s side.</p>'
      + '<div class="bk-err" id="bk-err"></div>';
    var foot = '<span class="sp"></span><button class="btn ghost" type="button" id="bk-cancel">Cancel</button><button class="btn" type="button" id="bk-save">' + (a ? 'Save account' : 'Add account') + '</button>';
    openModal(a ? 'Edit account' : 'Add account', body, foot);
    // Auto-pick the normal balance from the type when adding.
    if (!a){
      var typeSel = document.getElementById('bk-a-type');
      typeSel.onchange = function(){
        var credit = (this.value === 'liability' || this.value === 'equity' || this.value === 'income');
        document.getElementById('bk-a-nb').value = credit ? 'credit' : 'debit';
      };
      typeSel.onchange();
    }
    document.getElementById('bk-cancel').onclick = closeModal;
    document.getElementById('bk-save').onclick = async function(){
      var err = document.getElementById('bk-err'); err.textContent = '';
      var name = document.getElementById('bk-a-name').value.trim();
      if (!name){ err.textContent = 'Enter an account name.'; return; }
      this.disabled = true;
      try {
        if (a){
          var patch = { name: name, normal_balance: document.getElementById('bk-a-nb').value,
                        is_contra: document.getElementById('bk-a-contra').checked };
          var av = document.getElementById('bk-a-arch'); if (av) patch.archived = av.checked;
          var r = await K().api('PATCH', '/ps_gl_accounts?id=eq.' + encodeURIComponent(a.id), patch, 'return=minimal');
          if (!r.ok) throw new Error('Save failed (' + r.status + ').');
        } else {
          var code = document.getElementById('bk-a-code').value.trim();
          if (!code){ throw new Error('Enter a code.'); }
          if (acctByCode(code)){ throw new Error('Code ' + code + ' is already used.'); }
          var body2 = { code: code, name: name, type: document.getElementById('bk-a-type').value,
                        normal_balance: document.getElementById('bk-a-nb').value,
                        is_contra: document.getElementById('bk-a-contra').checked, sort: 95 };
          var r2res = await K().api('POST', '/ps_gl_accounts', body2, 'return=minimal');
          if (!r2res.ok) throw new Error('Add failed (' + r2res.status + ').');
        }
        closeModal(); await window.renderBookkeeping(true);
      } catch (e){ err.textContent = String(e && e.message || e); this.disabled = false; }
    };
  }

  // ---- CSV export ------------------------------------------------------------
  function journalCsv(){
    var rows = [['Date', 'Memo', 'Source', 'Ref', 'Account code', 'Account', 'Debit', 'Credit', 'Void']];
    S.entries.forEach(function(e){
      if (S.jFrom && e.entry_date < S.jFrom) return;
      if (S.jTo && e.entry_date > S.jTo) return;
      (e.lines || []).forEach(function(l){
        var a = acctByCode(l.account_code);
        rows.push([e.entry_date, e.memo || '', e.source || '', e.ref || '', l.account_code, a ? a.name : '', num(l.debit).toFixed(2), num(l.credit).toFixed(2), e.void ? 'void' : '']);
      });
    });
    var csv = rows.map(function(r){ return r.map(function(c){ var s = String(c == null ? '' : c); return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; }).join(','); }).join('\n');
    var blob = new Blob([csv], { type: 'text/csv' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a'); a.href = url; a.download = 'proctor-journal-' + today() + '.csv';
    document.body.appendChild(a); a.click(); document.body.removeChild(a);
    setTimeout(function(){ URL.revokeObjectURL(url); }, 2000);
  }

  // ---- Vehicle & mileage (personal car used for business, CRA/ITA) -----------
  // Two CRA methods, both supported: the per-km allowance (reimburse the owner
  // tax-free at the prescribed rate) or actual vehicle expenses x business-use %.
  // A trip logbook (ps_mileage_log) backs the claim. Use one method, not both.
  // Prescribed per-km rates are set per CALENDAR YEAR and adjusted for the
  // province/territory (territories add $0.04/km). Config, annual odometer and
  // fiscal year-end live in localStorage (single-tenant owner tool).
  var MILE_DEFAULT_RATES = { '2024': { t1: 0.70, t2: 0.64 }, '2025': { t1: 0.72, t2: 0.66 }, '2026': { t1: 0.73, t2: 0.67 } };
  var MILE_TERRITORIES = { NT: 1, YT: 1, NU: 1 };
  function mileConfig(){
    var d = { byYear: {}, lim: 5000, province: 'ON', terr: 0.04, fiscalYE: '12-31', odo: {} };
    try {
      var v2 = JSON.parse(localStorage.getItem('bk_mile_cfg') || 'null');
      if (v2){ d.lim = num(v2.lim) || d.lim; d.province = v2.province || d.province; d.terr = (v2.terr != null ? num(v2.terr) : d.terr); d.fiscalYE = v2.fiscalYE || d.fiscalYE; d.byYear = Object.assign({}, v2.byYear || {}); d.odo = Object.assign({}, v2.odo || {}); }
      else { var old = JSON.parse(localStorage.getItem('bk_mile_rates') || 'null'); if (old){ d.lim = num(old.lim) || d.lim; d.byYear[String(new Date().getUTCFullYear())] = { t1: num(old.t1) || 0.73, t2: num(old.t2) || 0.67 }; } }
    } catch(e){}
    for (var k in MILE_DEFAULT_RATES){ if (!d.byYear[k]) d.byYear[k] = { t1: MILE_DEFAULT_RATES[k].t1, t2: MILE_DEFAULT_RATES[k].t2 }; }
    return d;
  }
  function saveMileConfig(c){ try { localStorage.setItem('bk_mile_cfg', JSON.stringify(c)); } catch(e){} }
  function ratesForYear(y){
    var c = mileConfig(), yr = c.byYear[String(y)] || MILE_DEFAULT_RATES[String(y)] || MILE_DEFAULT_RATES['2026'];
    var top = MILE_TERRITORIES[c.province] ? num(c.terr) : 0;
    return { t1: r2(num(yr.t1) + top), t2: r2(num(yr.t2) + top), lim: num(c.lim) || 5000, province: c.province, terr: top, baseT1: num(yr.t1), baseT2: num(yr.t2) };
  }
  // Allowance across business trips in date order, splitting a single trip at the
  // 5,000 km line so the rate steps down mid-trip when the cumulative crosses it.
  function tieredAllowance(bizTrips, year){
    var r = ratesForYear(year), lim = r.lim, cum = 0, total = 0, byId = {};
    bizTrips.forEach(function(t){
      var km = num(t.km), before = cum, after = cum + km;
      var hi = Math.max(0, Math.min(after, lim) - Math.min(before, lim));
      var lo = r2(km - hi), amt = r2(hi * r.t1 + lo * r.t2);
      cum = after; total = r2(total + amt); byId[t.id] = amt;
    });
    return { total: total, byId: byId, rate: r };
  }
  function tripsForYear(y){ return (S.trips || []).filter(function(t){ return String(t.trip_date || '').slice(0, 4) === String(y); }); }
  function fiscalDeadline(year, ye){
    var p = String(ye || '12-31').split('-'), mm = parseInt(p[0], 10) || 12, dd = parseInt(p[1], 10) || 31;
    var yeD = new Date(Date.UTC(parseInt(year, 10), mm - 1, dd)), due = new Date(yeD.getTime() + 180 * 864e5);
    function lbl(d){ return d.toISOString().slice(0, 10); }
    return { yeLabel: lbl(yeD), dueLabel: lbl(due), dueDate: due };
  }
  function deadlineWarn(dl){ try { return Date.now() >= dl.dueDate.getTime() - 30 * 864e5; } catch(e){ return false; } }
  async function loadTrips(force){
    if (S.trips && !force) return;
    try { var r = await K().api('GET', '/ps_mileage_log?order=trip_date.desc'); S.trips = r.ok ? (await r.json()) : []; }
    catch (e){ S.trips = []; }
  }
  function mileSummary(y){
    var all = tripsForYear(y);
    var biz = all.filter(function(t){ return t.is_business; }).slice().sort(function(a, b){ return String(a.trip_date || '').localeCompare(String(b.trip_date || '')); });
    var bizKm = 0, parking = 0, tripTotal = 0;
    biz.forEach(function(t){ bizKm += num(t.km); });
    all.forEach(function(t){ parking += num(t.parking); tripTotal += num(t.km); });
    var ta = tieredAllowance(biz, y);
    var c = mileConfig(), odo = c.odo && c.odo[String(y)];
    var odoTotal = odo && num(odo.close) > num(odo.open) ? r2(num(odo.close) - num(odo.open)) : 0;
    var total = odoTotal || r2(tripTotal);
    bizKm = r2(bizKm);
    return { total: total, business: bizKm, personal: r2(Math.max(0, total - bizKm)), pct: total > 0 ? Math.round(bizKm / total * 1000) / 10 : 0,
      allowance: ta.total, byId: ta.byId, rate: ta.rate, parking: r2(parking), odoTotal: odoTotal, tripTotal: r2(tripTotal) };
  }
  function viewVehicle(){
    var y = S.mYear, sm = mileSummary(y), c = mileConfig(), r = sm.rate;
    var posted = (S.entries || []).some(function(e){ return !e.void && e.source === 'mileage' && String(e.ref) === 'MILE-' + y; });
    var years = {}; (S.trips || []).forEach(function(t){ var yy = String(t.trip_date || '').slice(0, 4); if (yy) years[yy] = 1; });
    years[String(new Date().getUTCFullYear())] = 1; years[String(y)] = 1; Object.keys(MILE_DEFAULT_RATES).forEach(function(k){ years[k] = 1; });
    var yrOpts = Object.keys(years).sort().reverse().map(function(yy){ return '<option value="' + yy + '"' + (String(yy) === String(y) ? ' selected' : '') + '>' + yy + '</option>'; }).join('');
    var provOpts = ['ON','AB','BC','MB','NB','NL','NS','PE','QC','SK','NT','YT','NU'].map(function(p){ return '<option value="' + p + '"' + (p === c.province ? ' selected' : '') + '>' + p + '</option>'; }).join('');
    var hiLeft = Math.max(0, (r.lim || 5000) - sm.business);
    var h = '<div class="bk-bar"><div class="btns"><button class="btn sm" type="button" data-act="bk-trip-new">+ Log a trip</button>'
      + '<button class="btn sm ghost" type="button" data-act="bk-mile-report" data-year="' + y + '">Download ' + y + ' claim (PDF)</button></div>'
      + '<span class="sp"></span><label class="note" style="margin:0">Year</label><select data-act="bk-mile-year" style="padding:6px 8px;font-size:13px;border:1px solid var(--hair);border-radius:8px">' + yrOpts + '</select></div>';
    h += '<div class="bk-kpis">'
      + kpi('Total km', (sm.total).toLocaleString(), sm.odoTotal ? 'From odometer' : 'From logged trips')
      + kpi('Business km', (sm.business).toLocaleString(), sm.pct + '% business use')
      + kpi('Per-km allowance', money(sm.allowance), 'Owed to you (YTD, tiered)')
      + kpi('High-rate km left', hiLeft.toLocaleString(), 'of ' + (r.lim || 5000).toLocaleString() + ' at $' + r.t1.toFixed(2) + '/km')
      + '</div>';
    // Rate editor (per calendar year + province top-up)
    h += '<div class="bk-card"><div class="bk-card-h"><div><h3 style="font-size:13px">CRA prescribed rate &mdash; ' + y + '</h3><p class="sub">Rates are set per calendar year; territories (NT/YT/NU) add $' + num(c.terr).toFixed(2) + '/km. Confirm each year on CRA\'s Automobile Allowance Rates page.</p></div></div>'
      + '<div class="bk-bar" style="padding:2px 16px 14px;flex-wrap:wrap"><label class="note" style="margin:0">First</label><input type="number" step="1" data-mile="lim" value="' + esc(c.lim) + '" style="width:80px;padding:6px 8px;border:1px solid var(--hair);border-radius:8px"/>'
      + '<label class="note" style="margin:0">km at $</label><input type="number" step="0.01" data-mile="t1" value="' + esc(r.baseT1) + '" style="width:76px;padding:6px 8px;border:1px solid var(--hair);border-radius:8px"/>'
      + '<label class="note" style="margin:0">then $</label><input type="number" step="0.01" data-mile="t2" value="' + esc(r.baseT2) + '" style="width:76px;padding:6px 8px;border:1px solid var(--hair);border-radius:8px"/>'
      + '<label class="note" style="margin:0">/km &nbsp; Province</label><select data-mile="prov" style="padding:6px 8px;font-size:13px;border:1px solid var(--hair);border-radius:8px">' + provOpts + '</select>'
      + '<button class="btn sm ghost" type="button" data-act="bk-mile-rate-save" data-year="' + y + '">Save rate</button>'
      + (r.terr > 0 ? '<span class="note" style="margin:0">Territory rate: $' + r.t1.toFixed(2) + ' / $' + r.t2.toFixed(2) + '</span>' : '') + '</div></div>';
    // Annual odometer (true total km -> accurate business-use %)
    var odo = (c.odo && c.odo[String(y)]) || {};
    h += '<div class="bk-card"><div class="bk-card-h"><div><h3 style="font-size:13px">Annual odometer &mdash; ' + y + ' (optional)</h3><p class="sub">Opening (year start) and closing (year end) readings give the true total km, so the business-use % is accurate even when you only log business trips.</p></div></div>'
      + '<div class="bk-bar" style="padding:2px 16px 14px;flex-wrap:wrap"><label class="note" style="margin:0">Opening</label><input type="number" step="1" data-mile="odoOpen" value="' + esc(odo.open != null ? odo.open : '') + '" style="width:120px;padding:6px 8px;border:1px solid var(--hair);border-radius:8px"/>'
      + '<label class="note" style="margin:0">Closing</label><input type="number" step="1" data-mile="odoClose" value="' + esc(odo.close != null ? odo.close : '') + '" style="width:120px;padding:6px 8px;border:1px solid var(--hair);border-radius:8px"/>'
      + '<button class="btn sm ghost" type="button" data-act="bk-mile-odo-save" data-year="' + y + '">Save odometer</button>'
      + (sm.odoTotal ? '<span class="note" style="margin:0">Total ' + sm.odoTotal.toLocaleString() + ' km</span>' : '') + '</div></div>';
    // Reimbursement + 180-day (ITA 78(4)) reminder
    var owed = r2(sm.allowance + sm.parking), dl = fiscalDeadline(y, c.fiscalYE), danger = sm.allowance > 0 && deadlineWarn(dl);
    h += '<div class="bk-card"><div class="bk-card-h"><div><h3 style="font-size:13px">Record mileage reimbursement</h3><p class="sub">Books Dr 5031 Vehicle &amp; Mileage' + (sm.parking > 0 ? ' + Dr 5030 Travel (parking/tolls)' : '') + ' / Cr 2200 Shareholder Loan &mdash; the corporation owes you, the owner, a tax-free allowance.</p></div>'
      + '<div class="btns">' + (posted ? '<span class="pill income">Posted for ' + y + '</span>' : '<button class="btn sm" type="button" data-act="bk-mile-post" data-year="' + y + '">Post ' + money(owed) + '</button>') + '</div></div>'
      + '<div style="padding:0 16px 14px"><p class="note" style="margin:0' + (danger ? ';color:#b45309;font-weight:600' : '') + '">Pay the accrued allowance to yourself within 180 days of your fiscal year-end (' + esc(dl.yeLabel) + ') &mdash; by <strong>' + esc(dl.dueLabel) + '</strong> &mdash; or ITA 78(4) defers the corporation\'s deduction until it is paid. <a href="#" data-act="bk-mile-ye" data-year="' + y + '" style="color:#1d4ed8">Change year-end</a></p>'
      + (sm.parking > 0 ? '<p class="note" style="margin:4px 0 0">Parking &amp; tolls this year: ' + money(sm.parking) + ' (100% deductible, included above).</p>' : '') + '</div></div>';
    var rows = tripsForYear(y).slice().sort(function(a, b){ return String(b.trip_date || '').localeCompare(String(a.trip_date || '')); }).map(function(t){
      var routeTxt = (t.start_address || t.end_address) ? ((t.start_address || '?') + ' → ' + (t.end_address || '?')) : '';
      var allow = t.is_business ? (sm.byId[t.id] != null ? money(sm.byId[t.id]) : '—') : '—';
      return '<tr class="clickable" data-act="bk-trip-edit" data-id="' + esc(t.id) + '"><td class="muted" style="white-space:nowrap">' + esc(t.trip_date || '') + '</td>'
        + '<td>' + (esc(t.purpose || '') || '<span class="muted">(no purpose)</span>') + (t.vehicle ? ' <span class="muted">' + esc(t.vehicle) + '</span>' : '')
        + (t.client ? '<div class="muted" style="font-size:12px">Client: ' + esc(t.client) + '</div>' : '')
        + (routeTxt ? '<div class="muted" style="font-size:12px">' + esc(routeTxt) + '</div>' : '') + '</td>'
        + '<td>' + (t.is_business ? '<span class="pill income">Business</span>' : '<span class="pill manual">Personal</span>') + '</td>'
        + '<td class="num">' + (num(t.km)).toLocaleString() + ' km</td>'
        + '<td class="num">' + allow + '</td>'
        + '<td class="right"><button class="btn sm ghost" type="button" data-act="bk-trip-del" data-id="' + esc(t.id) + '">Delete</button></td></tr>';
    }).join('');
    h += '<div class="bk-card"><div class="bk-card-h"><div><h3>Mileage log ' + y + '</h3><p class="sub">A logbook of trips supports the claim: date, start, destination, client, purpose and km. Keep it six years.</p></div></div>'
      + '<div class="tbl-wrap"><table><thead><tr><th>Date</th><th>Purpose / destination</th><th>Type</th><th class="num">Km</th><th class="num">Allowance</th><th></th></tr></thead><tbody>'
      + (rows || '<tr><td colspan="6"><div class="empty">No trips logged for ' + y + '.</div></td></tr>')
      + '</tbody></table></div></div>'
      + '<p class="note">As an incorporated owner the per-km allowance is your method; actual vehicle costs are not claimed on top of it (that is the sole-proprietor method). If the corporation owned the vehicle, personal use would instead be a T4 taxable benefit.</p>';
    return h;
  }
  function openTripModal(id){
    var t = id ? (S.trips || []).filter(function(x){ return x.id === id; })[0] : null;
    var body = '<div class="bk-grid2">'
      + '<div><label>Date</label><input type="date" id="bk-t-date" value="' + esc(t ? t.trip_date : today()) + '"/></div>'
      + '<div><label>Type</label><select id="bk-t-type"><option value="business"' + ((!t || t.is_business) ? ' selected' : '') + '>Business</option><option value="personal"' + ((t && !t.is_business) ? ' selected' : '') + '>Personal</option></select></div>'
      + '<div class="full"><label>Start address</label><input type="text" id="bk-t-start" value="' + esc(t ? (t.start_address || '') : '') + '" placeholder="e.g. 123 Main St, Hearst ON"/></div>'
      + '<div class="full"><label>End address</label><input type="text" id="bk-t-end" value="' + esc(t ? (t.end_address || '') : '') + '" placeholder="e.g. 1 Bay Rd, Constance Lake ON"/></div>'
      + '<div class="full"><div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">'
        + '<button class="btn sm ghost" type="button" id="bk-t-calc">Calculate km from addresses</button>'
        + '<label style="margin:0;display:flex;gap:6px;align-items:center;cursor:pointer;font-size:13px;text-transform:none;font-weight:500;letter-spacing:0;color:var(--ink,#334155)"><input type="checkbox" id="bk-t-rt" style="margin:0"/> Round trip</label>'
        + '<span id="bk-t-calc-status" style="margin:0;font-size:13px;color:var(--ink,#334155)"></span>'
      + '</div></div>'
      + '<div><label>Odometer start</label><input type="number" step="1" id="bk-t-odo1" value="' + esc(t && t.odo_start != null ? t.odo_start : '') + '" placeholder="optional"/></div>'
      + '<div><label>Odometer end</label><input type="number" step="1" id="bk-t-odo2" value="' + esc(t && t.odo_end != null ? t.odo_end : '') + '" placeholder="optional"/></div>'
      + '<div><label>Kilometres</label><input type="number" step="0.1" id="bk-t-km" value="' + esc(t ? t.km : '') + '" placeholder="0"/></div>'
      + '<div><label>Parking / tolls ($)</label><input type="number" step="0.01" id="bk-t-parking" value="' + esc(t && t.parking != null ? t.parking : '') + '" placeholder="0.00"/></div>'
      + '<div><label>Client / project</label><input type="text" id="bk-t-client" value="' + esc(t ? (t.client || '') : '') + '" placeholder="e.g. Constance Lake FN"/></div>'
      + '<div><label>Vehicle</label><input type="text" id="bk-t-vehicle" value="' + esc(t ? (t.vehicle || '') : '') + '" placeholder="optional"/></div>'
      + '<div class="full"><label>Purpose</label><input type="text" id="bk-t-purpose" value="' + esc(t ? (t.purpose || '') : '') + '" placeholder="e.g. Site visit, client meeting, conference"/></div>'
      + '</div><div class="bk-err" id="bk-err"></div>';
    var foot = '<span class="sp"></span>' + (t ? '<button class="btn ghost" type="button" id="bk-t-del">Delete</button>' : '') + '<button class="btn ghost" type="button" id="bk-cancel">Cancel</button><button class="btn" type="button" id="bk-save">' + (t ? 'Save trip' : 'Log trip') + '</button>';
    openModal(t ? 'Edit trip' : 'Log a trip', body, foot);
    document.getElementById('bk-cancel').onclick = closeModal;
    var dl = document.getElementById('bk-t-del'); if (dl) dl.onclick = function(){ closeModal(); deleteTrip(t.id); };
    document.getElementById('bk-t-calc').onclick = async function(){
      var btn = this, st = document.getElementById('bk-t-calc-status');
      var s = document.getElementById('bk-t-start').value.trim();
      var en = document.getElementById('bk-t-end').value.trim();
      if (!s || !en){ st.textContent = 'Enter both addresses first.'; return; }
      st.textContent = 'Calculating...'; btn.disabled = true;
      try {
        var d = await calcDistance(s, en);
        var rt = document.getElementById('bk-t-rt').checked;
        var km = rt ? r2(num(d.km) * 2) : r2(num(d.km));
        var approx = d.method === 'estimate' || d.approx;
        document.getElementById('bk-t-km').value = km;
        st.textContent = (d.method === 'estimate' ? 'Estimated ~' : '') + km + ' km' + (rt ? ' (round trip)' : '')
          + (approx ? ' - approximate, confirm it' : '') + '.';
      } catch (e){ st.textContent = String(e && e.message || e); }
      finally { btn.disabled = false; }
    };
    // Odometer start/end auto-fills km (end - start) when both are present.
    function syncOdoKm(){
      var o1 = document.getElementById('bk-t-odo1'), o2 = document.getElementById('bk-t-odo2'), kmEl = document.getElementById('bk-t-km');
      if (o1.value !== '' && o2.value !== '' && num(o2.value) > num(o1.value)) kmEl.value = r2(num(o2.value) - num(o1.value));
    }
    document.getElementById('bk-t-odo1').oninput = syncOdoKm;
    document.getElementById('bk-t-odo2').oninput = syncOdoKm;
    document.getElementById('bk-save').onclick = async function(){
      var err = document.getElementById('bk-err'); err.textContent = '';
      var o1 = document.getElementById('bk-t-odo1').value, o2 = document.getElementById('bk-t-odo2').value;
      var km = num(document.getElementById('bk-t-km').value);
      if (km <= 0 && o1 !== '' && o2 !== '' && num(o2) > num(o1)) km = r2(num(o2) - num(o1));
      if (km <= 0){ err.textContent = 'Enter the kilometres (or odometer start and end).'; return; }
      var b = { trip_date: document.getElementById('bk-t-date').value || today(), km: r2(km),
                purpose: document.getElementById('bk-t-purpose').value.trim() || null,
                is_business: document.getElementById('bk-t-type').value === 'business',
                vehicle: document.getElementById('bk-t-vehicle').value.trim() || null,
                start_address: document.getElementById('bk-t-start').value.trim() || null,
                end_address: document.getElementById('bk-t-end').value.trim() || null,
                client: document.getElementById('bk-t-client').value.trim() || null,
                odo_start: o1 !== '' ? r2(num(o1)) : null,
                odo_end: o2 !== '' ? r2(num(o2)) : null,
                parking: r2(num(document.getElementById('bk-t-parking').value)) || null };
      this.disabled = true;
      try {
        async function saveTrip(payload){
          if (t) return K().api('PATCH', '/ps_mileage_log?id=eq.' + encodeURIComponent(t.id), payload, 'return=minimal');
          payload.created_by = K().jwtEmail();
          return K().api('POST', '/ps_mileage_log', payload, 'return=minimal');
        }
        var r = await saveTrip(b), tx = '';
        if (!r.ok){ try { tx = await r.text(); } catch(x){} }
        // Newer columns not migrated yet: strip them and retry so the trip still saves.
        if (!r.ok && /start_address|end_address|client|odo_start|odo_end|parking/.test(tx)){
          ['start_address','end_address','client','odo_start','odo_end','parking'].forEach(function(k){ delete b[k]; });
          r = await saveTrip(b); tx = '';
          if (!r.ok){ try { tx = await r.text(); } catch(x){} }
        }
        if (!r.ok) throw new Error(/ps_mileage_log|relation|does not exist/.test(tx) ? 'Run supabase/platform/bookkeeping.sql on the platform project first.' : ('Save failed (' + r.status + ').'));
        S.trips = null; closeModal(); await window.renderBookkeeping(true);
      } catch (e){ err.textContent = String(e && e.message || e); this.disabled = false; }
    };
  }
  async function calcDistance(start, end){
    var r = await K().afetch(K().PBASE + '/functions/v1/platform-mileage-distance', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ start: start, end: end }) });
    var d = {}; try { d = await r.json(); } catch(e){}
    if (!r.ok || (d && d.error)) throw new Error((d && d.error) || ('Could not calculate the distance (' + r.status + ').'));
    return d;
  }
  async function deleteTrip(id){
    if (!(await K().dlgConfirm('Delete this trip?', { title: 'Delete trip', okText: 'Delete' }))) return;
    var r = await K().api('DELETE', '/ps_mileage_log?id=eq.' + encodeURIComponent(id), null, 'return=minimal');
    if (r.ok){ S.trips = null; await window.renderBookkeeping(true); } else await K().dlgAlert('Could not delete the trip.');
  }
  async function postMileage(year){
    var sm = mileSummary(year), owed = r2(sm.allowance + sm.parking);
    if (owed <= 0){ await K().dlgAlert('No business kilometres logged for ' + year + '.'); return; }
    if ((S.entries || []).some(function(e){ return !e.void && e.source === 'mileage' && String(e.ref) === 'MILE-' + year; })){ await K().dlgAlert('A reimbursement is already posted for ' + year + '. Void it first to re-post.'); return; }
    var veh = acctByCode('5031') ? '5031' : (acctByCode('5030') ? '5030' : null);
    if (!veh){ await K().dlgAlert('Add a 5031 Vehicle & Mileage expense account first (re-run bookkeeping.sql).'); return; }
    var cred = acctByCode('2200') ? '2200' : (cashFallback() || '1000');
    var park = sm.parking > 0 ? (acctByCode('5030') ? '5030' : veh) : null;
    var desc = 'Post a ' + money(owed) + ' mileage reimbursement for ' + year + ' (' + (sm.business).toLocaleString() + ' business km'
      + (sm.parking > 0 ? ' + ' + money(sm.parking) + ' parking/tolls' : '') + ')? Books Dr ' + veh + ' Vehicle & Mileage'
      + (park ? ' + Dr ' + park + ' Travel' : '') + ' / Cr ' + cred + ' Shareholder Loan.';
    if (!(await K().dlgConfirm(desc, { title: 'Record reimbursement', okText: 'Post' }))) return;
    try {
      var lines = [{ account_code: veh, debit: sm.allowance, credit: 0 }];
      if (park) lines.push({ account_code: park, debit: sm.parking, credit: 0 });
      lines.push({ account_code: cred, debit: 0, credit: owed });
      await postEntry({ entry_date: year + '-12-31', memo: 'Mileage reimbursement ' + year + ' (' + (sm.business).toLocaleString() + ' km @ CRA rate'
        + (sm.parking > 0 ? ' + parking' : '') + ')', source: 'mileage', ref: 'MILE-' + year }, lines);
      await window.renderBookkeeping(true);
    } catch (e){ await K().dlgAlert(String(e && e.message || e)); }
  }
  function saveMileRateYear(year){
    var root = document.getElementById('bk-root'); if (!root) return;
    var g = function(k){ var e2 = root.querySelector('[data-mile="' + k + '"]'); return e2 ? e2.value : ''; };
    var c = mileConfig();
    c.lim = num(g('lim')) || 5000; c.province = g('prov') || c.province;
    c.byYear[String(year)] = { t1: num(g('t1')), t2: num(g('t2')) };
    saveMileConfig(c); window.renderBookkeeping();
  }
  function saveMileOdo(year){
    var root = document.getElementById('bk-root'); if (!root) return;
    var g = function(k){ var e2 = root.querySelector('[data-mile="' + k + '"]'); return e2 ? e2.value : ''; };
    var c = mileConfig(); c.odo = c.odo || {};
    var o = g('odoOpen'), cl = g('odoClose');
    if (o === '' && cl === '') delete c.odo[String(year)]; else c.odo[String(year)] = { open: o !== '' ? num(o) : null, close: cl !== '' ? num(cl) : null };
    saveMileConfig(c); window.renderBookkeeping();
  }
  async function changeFiscalYE(year){
    var c = mileConfig();
    var v = await K().dlgPrompt('Fiscal year-end as MM-DD (e.g. 12-31 for Dec 31, 03-31 for Mar 31):', c.fiscalYE || '12-31', { title: 'Fiscal year-end' });
    if (v == null) return;
    if (!/^\d{2}-\d{2}$/.test(String(v).trim())){ await K().dlgAlert('Enter the date as MM-DD, e.g. 12-31.'); return; }
    c.fiscalYE = String(v).trim(); saveMileConfig(c); window.renderBookkeeping();
  }
  function mileReport(year){
    var sm = mileSummary(year), r = sm.rate, c = mileConfig();
    K().ensureJsPdf(function(){
      var doc = new window.jspdf.jsPDF({ unit: 'pt', format: 'letter' });
      var W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight(), M = 48, y = M, line = 14;
      function ensure(h){ if (y + h > H - M){ doc.addPage(); y = M; } }
      function row(cells, widths, aligns, bold){ ensure(line + 2); doc.setFont('helvetica', bold ? 'bold' : 'normal'); var x = M; for (var i = 0; i < cells.length; i++){ var al = aligns[i] || 'left'; doc.text(String(cells[i]), al === 'left' ? x : x + widths[i], y, { align: al }); x += widths[i]; } doc.setFont('helvetica', 'normal'); y += line; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(18); doc.text('Mileage Claim ' + year, M, y + 6); y += 26;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(10); doc.setTextColor(90);
      doc.text('Proctor Solutions  |  per-km allowance (CRA Reg. 7306)  |  ' + c.province + '  |  rates $' + r.t1.toFixed(2) + ' first ' + (r.lim).toLocaleString() + ' km, $' + r.t2.toFixed(2) + ' after', M, y); y += 14;
      doc.text('Business ' + sm.business.toLocaleString() + ' km of ' + sm.total.toLocaleString() + ' total (' + sm.pct + '% business use)', M, y); y += 20; doc.setTextColor(0);
      var cw = [60, 150, 150, 55, 70], aln = ['left','left','left','right','right'];
      doc.setFontSize(9);
      row(['Date', 'Route', 'Client / purpose', 'Km', 'Allowance'], cw, aln, true);
      doc.setDrawColor(210); doc.line(M, y - 9, W - M, y - 9);
      tripsForYear(year).filter(function(t){ return t.is_business; }).slice().sort(function(a, b){ return String(a.trip_date || '').localeCompare(String(b.trip_date || '')); }).forEach(function(t){
        var route = (t.start_address || t.end_address) ? ((t.start_address || '?') + ' -> ' + (t.end_address || '?')) : '-';
        var cp = (t.client ? t.client + ' - ' : '') + (t.purpose || '');
        row([t.trip_date || '', route.slice(0, 42), cp.slice(0, 42), num(t.km).toLocaleString(), sm.byId[t.id] != null ? money(sm.byId[t.id]) : ''], cw, aln);
      });
      y += 4; doc.setDrawColor(150); doc.line(M, y - 9, W - M, y - 9);
      row(['', '', 'Total allowance', sm.business.toLocaleString() + ' km', money(sm.allowance)], cw, aln, true);
      if (sm.parking > 0) row(['', '', 'Parking / tolls (100%)', '', money(sm.parking)], cw, aln, true);
      if (sm.parking > 0) row(['', '', 'Total reimbursement', '', money(r2(sm.allowance + sm.parking))], cw, aln, true);
      y += 16; doc.setFontSize(8); doc.setTextColor(120);
      var dl = fiscalDeadline(year, c.fiscalYE);
      doc.text('Prepared ' + today() + '. Pay the accrued allowance within 180 days of fiscal year-end (' + dl.yeLabel + '), by ' + dl.dueLabel + ', to preserve the deduction (ITA 78(4)). Retain this log and receipts for 6 years.', M, y, { maxWidth: W - 2 * M });
      doc.save('mileage-claim-' + year + '.pdf');
    }, function(){ K().dlgAlert('Could not load the PDF generator (offline?).'); });
  }

  // ---- Events (data-act; CSP blocks inline handlers) -------------------------
  document.addEventListener('click', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-act^="bk-"]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act');
    var id = el.getAttribute('data-id') || '';
    switch (act){
      case 'bk-refresh':      window.renderBookkeeping(true); break;
      case 'bk-tab':          go(el.getAttribute('data-tab') || 'journal'); break;
      case 'bk-new-income':   openIncomeExpense('income'); break;
      case 'bk-new-expense':  openIncomeExpense('expense'); break;
      case 'bk-new-transfer': openTransfer(); break;
      case 'bk-new-journal':  openGeneralJournal(); break;
      case 'bk-view-entry':   openEntry(id); break;
      case 'bk-void':         voidEntry(id); break;
      case 'bk-journal-csv':  journalCsv(); break;
      case 'bk-acct-new':     openAccount(''); break;
      case 'bk-acct-edit':    openAccount(id); break;
      case 'bk-view-doc':     bkOpenDoc(el.getAttribute('data-path') || ''); break;
      case 'bk-recon-add':    reconAdd(el.getAttribute('data-amt'), el.getAttribute('data-date'), el.getAttribute('data-desc')); break;
      case 'bk-recon-reconcile': reconcileCleared(); break;
      case 'bk-recon-clear':  S.bank = null; window.renderBookkeeping(); break;
      case 'bk-inc-import':   (async function(){ try { await importInvoice(el.getAttribute('data-num')); await window.renderBookkeeping(true); } catch(err){ await K().dlgAlert(String(err && err.message || err)); } })(); break;
      case 'bk-inc-import-all': importAllInvoices(); break;
      case 'bk-trip-new':     openTripModal(''); break;
      case 'bk-trip-edit':    openTripModal(id); break;
      case 'bk-trip-del':     deleteTrip(id); break;
      case 'bk-mile-post':    postMileage(el.getAttribute('data-year') || String(S.mYear)); break;
      case 'bk-mile-rate-save': saveMileRateYear(el.getAttribute('data-year') || String(S.mYear)); break;
      case 'bk-mile-odo-save':  saveMileOdo(el.getAttribute('data-year') || String(S.mYear)); break;
      case 'bk-mile-ye':        if (e.preventDefault) e.preventDefault(); changeFiscalYE(el.getAttribute('data-year') || String(S.mYear)); break;
      case 'bk-mile-report':    mileReport(el.getAttribute('data-year') || String(S.mYear)); break;
    }
  });
  document.addEventListener('change', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-act^="bk-"]') : null;
    if (!el) return;
    var act = el.getAttribute('data-act'), v = el.value;
    if (act === 'bk-jfrom'){ S.jFrom = v; window.renderBookkeeping(); }
    else if (act === 'bk-jto'){ S.jTo = v; window.renderBookkeeping(); }
    else if (act === 'bk-tb-date'){ S.rTB = v; window.renderBookkeeping(); }
    else if (act === 'bk-pl-from'){ S.rPLfrom = v; window.renderBookkeeping(); }
    else if (act === 'bk-pl-to'){ S.rPLto = v; window.renderBookkeeping(); }
    else if (act === 'bk-bs-date'){ S.rBS = v; window.renderBookkeeping(); }
    else if (act === 'bk-hst-from'){ S.rHSTfrom = v; window.renderBookkeeping(); }
    else if (act === 'bk-hst-to'){ S.rHSTto = v; window.renderBookkeeping(); }
    else if (act === 'bk-scan-file'){ _bkScan(el.files && el.files[0]); el.value = ''; }
    else if (act === 'bk-bank-file'){ _bkBank(el.files && el.files[0]); el.value = ''; }
    else if (act === 'bk-mile-year'){ S.mYear = v; window.renderBookkeeping(); }
  });
  // Drag & drop onto any .bk-drop: set the dropped file on its input and fire a
  // change, so the existing change handlers (scan / bank / attach) run unchanged.
  if (!window.__bkDropWired){
    window.__bkDropWired = true;
    function _bkZone(e){ return e.target && e.target.closest ? e.target.closest('.bk-drop') : null; }
    document.addEventListener('dragover', function(e){ var z = _bkZone(e); if (z){ e.preventDefault(); z.classList.add('bk-drop-over'); } });
    document.addEventListener('dragleave', function(e){ var z = _bkZone(e); if (z && !z.contains(e.relatedTarget)) z.classList.remove('bk-drop-over'); });
    document.addEventListener('drop', function(e){
      var z = _bkZone(e); if (!z) return; e.preventDefault(); z.classList.remove('bk-drop-over');
      var inp = z.querySelector('input[type=file]'), files = e.dataTransfer && e.dataTransfer.files;
      if (inp && files && files.length){ try { inp.files = files; } catch(err){} inp.dispatchEvent(new Event('change', { bubbles: true })); }
    });
  }
})();
