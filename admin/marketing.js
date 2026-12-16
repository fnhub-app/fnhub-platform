/* ============================================================================
 * marketing.js -- Dashboard -> Business -> Marketing (control plane).
 *
 * A directory of every First Nation, tribal council and governing body, with
 * contacts (housing, public works, administration) and a CRM: relationship
 * stage, activity history and follow-ups.
 *
 * Data: crm_accounts / crm_contacts / crm_activities / crm_suggestions /
 * crm_refresh_runs (schema: supabase/platform/crm.sql, super-admin RLS).
 *   - The directory loads from data/crm-directory.json (open government data),
 *     and the crm-directory-refresh Edge Function refreshes it monthly.
 *   - Contacts are PRIVATE. They come in by CSV import or by hand, and must
 *     never be added to this repo or to the static files.
 *   - The monthly agent never edits a contact. It files suggestions, and a
 *     person accepts or dismisses them in the Updates tab.
 *
 * CSP-safe: no inline handlers; everything goes through data-act="mk-*" and
 * delegated input/change listeners.
 * ========================================================================== */
(function(){
  'use strict';
  function K(){ return window._adminKit; }
  function esc(s){ return K().esc(s == null ? '' : String(s)); }
  function $(id){ return document.getElementById(id); }
  function val(id){ var e = $(id); return e ? String(e.value || '').trim() : ''; }
  function today(){ var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  function num(n){ return n == null ? '' : Number(n).toLocaleString('en-CA'); }
  // lower-case, accents stripped, punctuation collapsed: search + name matching
  function norm(s){ return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\u2018\u2019\u02bc'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim(); }

  var KINDS = [['nation', 'First Nations'], ['tribal_council', 'Tribal councils'], ['governing_body', 'Governing bodies'], ['other', 'Other organizations']];
  var KIND1 = { nation: 'First Nation', tribal_council: 'Tribal council', governing_body: 'Governing body', other: 'Organization' };
  var STAGES = [['none', 'Not started'], ['researching', 'Researching'], ['contacted', 'Contacted'], ['engaged', 'In conversation'], ['demo', 'Demo'], ['proposal', 'Proposal'], ['customer', 'Customer'], ['paused', 'Paused'], ['not_interested', 'Not interested']];
  var ROLES = [['housing_director', 'Housing director'], ['housing_manager', 'Housing manager'], ['housing_staff', 'Housing staff'], ['public_works', 'Public works / operators'], ['administration', 'Administration'], ['leadership', 'Leadership'], ['other', 'Other']];
  var ACTS = [['call', 'Call'], ['email', 'Email'], ['meeting', 'Meeting'], ['visit', 'Community visit'], ['event', 'Event / conference'], ['demo', 'Demo'], ['proposal', 'Proposal'], ['letter', 'Letter'], ['note', 'Note'], ['task', 'To do']];
  var CONSENT = [['published', 'Publicly posted business contact'], ['express', 'Gave permission'], ['none', 'Not recorded'], ['opted_out', 'Asked not to be contacted']];
  var CSTATUS = [['unverified', 'Not confirmed'], ['verified', 'Confirmed'], ['left', 'No longer there']];
  function lab(list, k){ for (var i = 0; i < list.length; i++){ if (list[i][0] === k) return list[i][1]; } return k || ''; }
  function opts(list, sel){ return list.map(function(o){ var v = Array.isArray(o) ? o[0] : o, t = Array.isArray(o) ? o[1] : o; return '<option value="' + esc(v) + '"' + (v === sel ? ' selected' : '') + '>' + esc(t) + '</option>'; }).join(''); }

  var S = { tab: 'directory', accounts: [], contacts: [], acts: [], sugg: [], runs: [], leads: [], missing: false, loaded: false, limit: 50, open: null, importRows: null };
  var F = { q: '', kind: 'nation', province: '', tc: '', gov: '', elec: '', stage: '', cover: '' };
  var CF = { q: '', role: '', status: '' };

  (function injectStyles(){
    if ($('mk-styles')) return;
    var st = document.createElement('style'); st.id = 'mk-styles';
    st.textContent = ''
      + '#mk-root .dash-kpis{margin-top:14px}'
      + '#mk-root .btn,.mk-sheet .btn{margin-top:0}'
      + '.mk-filters{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:14px 0 10px}'
      + '.mk-filters label{margin:0 0 4px}.mk-filters .wide{grid-column:span 2}'
      + '.mk-filters input,.mk-filters select,.mk-form input,.mk-form select,.mk-form textarea{width:100%;min-width:0;box-sizing:border-box;font-size:14px;padding:8px 10px}'
      + '.mk-bar{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:0 0 10px}.mk-bar .grow{flex:1;font-size:13px;color:var(--muted)}'
      + '.mk-chip{display:inline-block;font-size:11px;font-weight:700;border-radius:999px;padding:2px 9px;background:var(--bg);color:var(--muted);border:1px solid var(--hair);white-space:nowrap}'
      + '.mk-chip.on{background:var(--accent-light);color:var(--accent);border-color:transparent}'
      + '.mk-chip.warn{background:#fef3c7;color:#92400e;border-color:transparent}.mk-chip.bad{background:#fee2e2;color:#991b1b;border-color:transparent}'
      + '.mk-link{background:none;border:none;padding:0;font:inherit;font-weight:700;color:var(--ink);cursor:pointer;text-align:left}.mk-link:hover{color:var(--accent);text-decoration:underline}'
      + '.mk-note{font-size:12px;color:var(--muted);margin-top:2px}'
      + '.mk-sheet{position:fixed;inset:0;z-index:4000;background:rgba(20,24,22,.45);display:flex;justify-content:flex-end}'
      + '.mk-box{background:var(--bg);width:100%;max-width:880px;height:100%;overflow:auto;box-shadow:var(--shadow)}'
      + '.mk-hd{position:sticky;top:0;z-index:2;background:var(--surface);border-bottom:1px solid var(--hair);padding:16px 22px;display:flex;gap:12px;align-items:flex-start}'
      + '.mk-hd h2{font-family:var(--serif);font-weight:400;font-size:25px;line-height:1.15;margin:0}.mk-hd .tx{flex:1;min-width:0}'
      + '.mk-body{padding:4px 22px 40px}'
      + '.mk-facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px 18px;margin:10px 0 0}.mk-facts dt{font-size:11.5px;color:var(--muted);font-weight:700;margin:0}.mk-facts dd{margin:2px 0 0;font-size:13.5px;overflow-wrap:anywhere}'
      + '.mk-form{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px 14px;margin-top:10px}.mk-form label{margin:0 0 4px}.mk-form .full{grid-column:1/-1}'
      + '.mk-form textarea,.mk-sheet textarea{width:100%;box-sizing:border-box;border:1.5px solid var(--input-border);border-radius:8px;font-family:inherit;min-height:74px;background:var(--surface);color:var(--ink);resize:vertical}'
      + '.mk-person{display:flex;gap:12px;align-items:flex-start;padding:12px 0;border-top:1px solid var(--line)}.mk-person:first-child{border-top:none}.mk-person .tx{flex:1;min-width:0;font-size:13.5px}.mk-person a{color:var(--accent);overflow-wrap:anywhere}'
      + '.mk-acts{display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end}'
      + '.mk-check{display:flex;align-items:center;gap:8px;font-size:13.5px;font-weight:600}.mk-check input{width:auto}'
      + '.mk-warn{margin-top:14px;padding:11px 14px;border-radius:9px;font-size:13px;background:#fffbeb;border:1px solid #fde68a;color:#92400e}'
      + '.mk-board{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:12px;margin-top:14px}.mk-col{background:var(--surface);border:1px solid var(--hair);border-radius:var(--radius);padding:12px}.mk-col h4{margin:0 0 8px;font-size:13px;display:flex;justify-content:space-between}'
      + '.mk-col .mk-link{display:block;padding:8px 0;border-top:1px solid var(--line);width:100%;font-size:13px}'
      + '.mk-foot{font-size:11.5px;color:var(--muted);margin:14px 0 0;line-height:1.5}'
      + '@media(max-width:900px){.mk-filters{grid-template-columns:repeat(2,minmax(0,1fr))}}'
      + '@media(max-width:560px){.mk-filters,.mk-form,.mk-facts{grid-template-columns:1fr}.mk-filters .wide{grid-column:auto}.mk-hd{padding:14px 16px}.mk-body{padding:4px 16px 32px}.mk-person{flex-direction:column}.mk-acts{justify-content:flex-start}}';
    document.head.appendChild(st);
  })();

  // ---- Data --------------------------------------------------------------------
  // PostgREST returns at most 1000 rows, so page through.
  async function loadAll(path){
    var out = [], size = 1000;
    for (var off = 0; off < 50000; off += size){
      var r = await K().api('GET', path + (path.indexOf('?') < 0 ? '?' : '&') + 'limit=' + size + '&offset=' + off);
      if (!r.ok) throw new Error(await r.text());
      var rows = await r.json() || [];
      out = out.concat(rows);
      if (rows.length < size) break;
    }
    return out;
  }
  async function load(){
    try {
      var a = await Promise.all([
        loadAll('/crm_accounts?select=*&order=name.asc,id.asc'),
        loadAll('/crm_contacts?select=*&order=created_at.asc,id.asc'),
        loadAll('/crm_activities?select=*&order=occurred_on.desc,created_at.desc,id.asc'),
        loadAll('/crm_suggestions?select=*&order=created_at.desc,id.asc&or=(status.eq.new,status.eq.applied)'),
        loadAll('/crm_refresh_runs?select=*&order=month.desc')
      ]);
      S.accounts = a[0]; S.contacts = a[1]; S.acts = a[2]; S.sugg = a[3]; S.runs = a[4]; S.missing = false;
    } catch (e){ S.missing = true; }
    // Reseller leads: optional, so a missing reseller schema never blocks this page.
    try { S.leads = await loadAll('/reseller_customers?select=id,prospect_name,subdomain,status,submitted_date&status=neq.declined'); } catch (e2){ S.leads = []; }
    S.loaded = true; reindex();
  }
  var IX = { acc: {}, con: {}, act: {} };
  function reindex(){
    IX = { acc: {}, con: {}, act: {} };
    S.accounts.forEach(function(a){ IX.acc[a.id] = a; a._s = norm(a.name + ' ' + (a.chief || '') + ' ' + (a.address || '') + ' ' + (a.band_number || '')); });
    S.contacts.forEach(function(c){ (IX.con[c.account_id] = IX.con[c.account_id] || []).push(c); });
    S.acts.forEach(function(x){ (IX.act[x.account_id] = IX.act[x.account_id] || []).push(x); });
  }
  function acc(id){ return IX.acc[id] || null; }
  function byId(list, id){ for (var i = 0; i < list.length; i++){ if (String(list[i].id) === String(id)) return list[i]; } return null; }
  function current(id){ return (IX.con[id] || []).filter(function(c){ return c.status !== 'left'; }); }
  function covers(id, test){ return current(id).some(function(c){ return test.test(c.role); }); }
  function lastTouch(id){ var l = (IX.act[id] || []).filter(function(x){ return x.kind !== 'stage' && x.kind !== 'task'; }); return l.length ? l[0].occurred_on : ''; }
  function leadFor(a){
    var n = norm(a.name);
    for (var i = 0; i < S.leads.length; i++){ var l = S.leads[i]; if ((l.subdomain && l.subdomain === a.subdomain) || norm(l.prospect_name) === n) return l; }
    return null;
  }
  function openTasks(){ return S.acts.filter(function(x){ return x.follow_up_on && !x.follow_up_done_at; }).sort(function(a, b){ return a.follow_up_on < b.follow_up_on ? -1 : 1; }); }
  async function write(method, path, body, prefer){
    var r = await K().api(method, path, body, prefer || 'return=representation');
    if (!r.ok) throw new Error((await r.text()).slice(0, 300));
    return prefer && /minimal/.test(prefer) ? null : (await r.json().catch(function(){ return []; }));
  }

  // ---- Shell -------------------------------------------------------------------
  window.renderMarketing = async function(){
    var root = $('mk-root'); if (!root) return;
    if (!S.loaded) root.innerHTML = '<p class="sub" style="margin-top:14px;">Loading&hellip;</p>';
    await load(); draw();
  };
  function newSugg(){ return S.sugg.filter(function(x){ return x.status === 'new'; }); }
  function draw(){
    var root = $('mk-root'); if (!root) return;
    if (S.missing){ root.innerHTML = '<div class="card"><h3>Set up the Marketing portal</h3><p class="sub" style="margin:6px 0 0;">Run <code>supabase/platform/crm.sql</code> in the fnhub-platform SQL Editor, then reopen this page.</p></div>'; return; }
    if (!S.accounts.length){
      root.innerHTML = '<div class="card"><h3>Load the directory</h3><p class="sub" style="margin:6px 0 12px;">Adds every First Nation, tribal council and governing body, with office address, phone, website, chief and election system. The data is public, from Indigenous Services Canada.</p>'
        + '<button class="btn" type="button" data-act="mk-load-dir">Load directory</button><div class="msg" id="mk-msg"></div></div>'; return;
    }
    var nat = S.accounts.filter(function(a){ return a.kind === 'nation'; });
    var hs = nat.filter(function(a){ return covers(a.id, /^housing/); }).length, pw = nat.filter(function(a){ return covers(a.id, /^public_works/); }).length;
    var act = S.accounts.filter(function(a){ return ['contacted', 'engaged', 'demo', 'proposal'].indexOf(a.stage) >= 0; }).length;
    var tasks = openTasks(), late = tasks.filter(function(x){ return x.follow_up_on < today(); }).length, ns = newSugg().length;
    var kpi = function(l, v, m){ return '<div class="dash-kpi"><div class="l"><span>' + l + '</span></div><div class="v">' + v + '</div><div class="m">' + m + '</div></div>'; };
    var tabs = [['directory', 'Directory'], ['pipeline', 'Pipeline'], ['tasks', 'Follow-ups', tasks.length], ['contacts', 'Contacts'], ['updates', 'Updates', ns]];
    root.innerHTML = '<div class="dash-kpis">'
      + kpi('Nations', num(nat.length), num(S.accounts.length - nat.length) + ' councils and governing bodies')
      + kpi('Housing contact on file', num(hs), num(pw) + ' with a public works contact')
      + kpi('Active relationships', num(act), num(S.accounts.filter(function(a){ return a.stage === 'customer'; }).length) + ' customers')
      + kpi('Follow-ups due', num(tasks.filter(function(x){ return x.follow_up_on <= today(); }).length), late ? late + ' overdue' : 'none overdue')
      + '</div><div class="fin-subtabs">'
      + tabs.map(function(t){ return '<button type="button" class="fin-subtab' + (S.tab === t[0] ? ' active' : '') + '" data-act="mk-tab" data-tab="' + t[0] + '">' + t[1] + (t[2] ? ' (' + t[2] + ')' : '') + '</button>'; }).join('')
      + '</div><div class="msg" id="mk-msg"></div><div id="mk-view"></div>';
    view();
  }
  function view(){
    var v = $('mk-view'); if (!v) return;
    if (S.tab === 'directory'){ v.innerHTML = filtersHtml() + '<div id="mk-list"></div>' + footHtml(); list(); }
    else if (S.tab === 'pipeline') v.innerHTML = pipelineHtml();
    else if (S.tab === 'tasks') v.innerHTML = tasksHtml();
    else if (S.tab === 'contacts'){ v.innerHTML = contactsHtml(); contactList(); }
    else v.innerHTML = updatesHtml();
  }
  function footHtml(){
    return '<p class="mk-foot">Directory: Indigenous Services Canada (First Nation Profiles; First Nations and Tribal Councils Location) and each governing body\'s own member list. Homes: Statistics Canada, 2021 Census. Contains information licensed under the Open Government Licence &ndash; Canada. Not affiliated with or endorsed by the Government of Canada.</p>';
  }

  // ---- Directory ---------------------------------------------------------------
  function uniq(fn){ var o = {}; S.accounts.forEach(function(a){ (fn(a) || []).forEach(function(x){ if (x) o[x] = 1; }); }); return Object.keys(o).sort(function(a, b){ return a.localeCompare(b); }); }
  function sel(id, label, all, list, cur){ return '<div><label for="' + id + '">' + label + '</label><select id="' + id + '" data-mkf="1"><option value="">' + all + '</option>' + opts(list, cur) + '</select></div>'; }
  function filtersHtml(){
    return '<div class="mk-filters">'
      + '<div class="wide"><label for="mk-q">Name</label><input id="mk-q" type="search" placeholder="Nation, chief, town or band number" value="' + esc(F.q) + '"/></div>'
      + sel('mk-f-tc', 'Tribal council', 'All tribal councils', [['-', 'No tribal council']].concat(uniq(function(a){ return [a.tribal_council]; })), F.tc)
      + sel('mk-f-gov', 'Governing body', 'All governing bodies', [['-', 'None recorded']].concat(uniq(function(a){ return a.governing_bodies; })), F.gov)
      + sel('mk-f-kind', 'Show', 'Everything', KINDS, F.kind)
      + sel('mk-f-province', 'Province or territory', 'All', uniq(function(a){ return [a.province]; }), F.province)
      + sel('mk-f-elec', 'Election system', 'All', uniq(function(a){ return [a.election_system]; }), F.elec)
      + sel('mk-f-stage', 'Relationship', 'All', STAGES, F.stage)
      + sel('mk-f-cover', 'Contacts', 'All', [['housing', 'Has a housing contact'], ['nohousing', 'No housing contact'], ['pw', 'Has a public works contact'], ['nopw', 'No public works contact'], ['none', 'No contacts at all']], F.cover)
      + '</div>';
  }
  function filtered(){
    var words = norm(F.q).split(' ').filter(Boolean);
    return S.accounts.filter(function(a){
      if (F.kind && a.kind !== F.kind) return false;
      if (F.province && a.province !== F.province) return false;
      if (F.tc && (F.tc === '-' ? a.tribal_council : a.tribal_council !== F.tc)) return false;
      var g = a.governing_bodies || [];
      if (F.gov && (F.gov === '-' ? g.length : g.indexOf(F.gov) < 0)) return false;
      if (F.elec && a.election_system !== F.elec) return false;
      if (F.stage && a.stage !== F.stage) return false;
      if (F.cover === 'housing' && !covers(a.id, /^housing/)) return false;
      if (F.cover === 'nohousing' && covers(a.id, /^housing/)) return false;
      if (F.cover === 'pw' && !covers(a.id, /^public_works/)) return false;
      if (F.cover === 'nopw' && covers(a.id, /^public_works/)) return false;
      if (F.cover === 'none' && current(a.id).length) return false;
      return words.every(function(w){ return a._s.indexOf(w) >= 0; });
    });
  }
  function stageChip(a){ return a.do_not_contact ? '<span class="mk-chip bad">Do not contact</span>' : '<span class="mk-chip' + (a.stage === 'none' || a.stage === 'not_interested' || a.stage === 'paused' ? '' : ' on') + '">' + esc(lab(STAGES, a.stage)) + '</span>'; }
  function list(){
    var host = $('mk-list'); if (!host) return;
    var rows = filtered(), shown = rows.slice(0, S.limit);
    var any = F.q || F.province || F.tc || F.gov || F.elec || F.stage || F.cover || F.kind !== 'nation';
    host.innerHTML = '<div class="mk-bar"><span class="grow" aria-live="polite">' + num(rows.length) + ' found</span>'
      + (any ? '<button class="btn sm ghost" type="button" data-act="mk-clear">Clear filters</button>' : '')
      + '<button class="btn sm ghost" type="button" data-act="mk-export">Export CSV</button>'
      + '<button class="btn sm ghost" type="button" data-act="mk-add-org">Add organization</button></div>'
      + (!rows.length ? '<div class="empty">Nothing matches these filters.</div>'
        : '<div class="std-table-card"><div class="std-scroll"><table class="std-table"><thead><tr><th>Name</th><th>Tribal council</th><th>Governing body</th><th>Contacts</th><th>Relationship</th><th>Last activity</th></tr></thead><tbody>'
        + shown.map(function(a){
            var cs = current(a.id), h = cs.filter(function(c){ return /^housing/.test(c.role); })[0], p = cs.filter(function(c){ return c.role === 'public_works'; })[0];
            var sub = [a.province, a.kind === 'nation' ? (a.registered_total != null ? num(a.registered_total) + ' registered' : '') : num(a.member_count) + ' member nations'].filter(Boolean).join(' \u00b7 ');
            return '<tr class="clickable" data-act="mk-open" data-id="' + esc(a.id) + '"><td><button class="mk-link" type="button" data-act="mk-open" data-id="' + esc(a.id) + '">' + esc(a.name) + '</button><div class="mk-note">' + esc(sub) + '</div></td>'
              + '<td>' + esc(a.tribal_council || '') + '</td><td>' + esc((a.governing_bodies || []).join(', ')) + '</td>'
              + '<td>' + (h ? '<div>' + esc(h.name || h.title || 'Housing') + '</div><div class="mk-note">' + esc(h.name ? (h.title || 'Housing') : 'Housing') + '</div>' : '')
              + (p ? '<div>' + esc(p.name || p.title || 'Public works') + '</div><div class="mk-note">' + esc(p.name ? (p.title || 'Public works') : 'Public works') + '</div>' : '')
              + (!h && !p ? (cs.length ? esc(cs.length + ' other') : '<span class="mk-note">None yet</span>') : '') + '</td>'
              + '<td>' + stageChip(a) + '</td><td>' + esc(lastTouch(a.id)) + '</td></tr>';
          }).join('') + '</tbody></table></div></div>'
        + (rows.length > shown.length ? '<div style="text-align:center;margin-top:12px;"><button class="btn ghost" type="button" data-act="mk-more">Show ' + Math.min(100, rows.length - shown.length) + ' more</button></div>' : ''));
  }

  // ---- Account sheet -------------------------------------------------------------
  function safeUrl(u){ return /^https?:\/\//i.test(String(u || '')) ? u : ''; }
  function link(u, t){ return safeUrl(u) ? '<a href="' + esc(u) + '" target="_blank" rel="noopener noreferrer" style="color:var(--accent);">' + esc(t) + '</a>' : ''; }
  function fact(k, v){ return v ? '<div><dt>' + k + '</dt><dd>' + v + '</dd></div>' : ''; }
  function openSheet(id, fresh){
    if (!acc(id)) return;
    S.open = id; var old = $('mk-sheet');
    if (!old){ old = document.createElement('div'); old.id = 'mk-sheet'; old.className = 'mk-sheet'; document.body.appendChild(old); document.body.style.overflow = 'hidden'; }
    var keep = old.firstChild ? old.firstChild.scrollTop : 0, same = old.getAttribute('data-id') === id;
    // Re-rendering after a contact or activity change must not lose typed relationship edits.
    var typed = {}; if (same && !fresh) old.querySelectorAll('[id^="mk-s-"]').forEach(function(e){ typed[e.id] = e.type === 'checkbox' ? e.checked : e.value; });
    var was = same && old.getAttribute('data-stage'); old.setAttribute('data-stage', acc(id).stage);
    old.setAttribute('data-id', id); old.innerHTML = sheetHtml(acc(id));
    Object.keys(typed).forEach(function(k){ if (k === 'mk-s-stage' && typed[k] === was) return; var e = $(k); if (!e) return; if (e.type === 'checkbox') e.checked = typed[k]; else e.value = typed[k]; });
    if (same) old.firstChild.scrollTop = keep; else { var x = old.querySelector('[data-act="mk-close"]'); if (x) x.focus(); }
  }
  function closeSheet(){ var s = $('mk-sheet'); if (s) s.remove(); document.body.style.overflow = ''; S.open = null; draw(); }
  function personHtml(c, a, showAcc){
    var stop = a.do_not_contact || c.consent === 'opted_out' || c.status === 'left';
    var tel = String(c.phone || '').replace(/\s*(ext|x|poste|local)\.?\s*:?\s*/i, ',').replace(/[^\d,+]/g, '');
    var lines = [];
    if (c.email) lines.push(stop ? esc(c.email) : '<a href="mailto:' + esc(c.email) + '">' + esc(c.email) + '</a>');
    if (c.phone) lines.push(stop ? esc(c.phone) : '<a href="tel:' + esc(tel) + '">' + esc(c.phone) + '</a>');
    return '<div class="mk-person"><div class="tx"><div><b>' + esc(c.name || c.title || 'Department') + '</b>' + (c.name && c.title ? ', ' + esc(c.title) : '') + '</div>'
      + (showAcc ? '<div><button class="mk-link" style="font-weight:600;" type="button" data-act="mk-open" data-id="' + esc(a.id) + '">' + esc(a.name) + '</button></div>' : '')
      + (lines.length ? '<div>' + lines.join(' &middot; ') + '</div>' : '')
      + '<div class="mk-note">' + [esc(lab(ROLES, c.role)), c.consent === 'opted_out' ? '<span class="mk-chip bad">Asked not to be contacted</span>' : '', c.status === 'left' ? '<span class="mk-chip bad">No longer there</span>' : (c.status === 'verified' ? '<span class="mk-chip on">Confirmed</span>' : '<span class="mk-chip warn">Not confirmed</span>'), c.verified_on ? 'Last seen ' + esc(c.verified_on) : '', link(c.source_url, 'Source')].filter(Boolean).join(' &middot; ') + '</div>'
      + (c.notes ? '<div class="mk-note">' + esc(c.notes) + '</div>' : '') + '</div>'
      + '<div class="mk-acts">' + (c.status !== 'verified' && !stop ? '<button class="btn sm ghost" type="button" data-act="mk-verify" data-id="' + esc(c.id) + '">Confirm</button>' : '')
      + (stop ? '' : '<button class="btn sm ghost" type="button" data-act="mk-log" data-acc="' + esc(a.id) + '" data-id="' + esc(c.id) + '">Log activity</button>')
      + '<button class="btn sm ghost" type="button" data-act="mk-edit-contact" data-id="' + esc(c.id) + '">Edit</button></div></div>';
  }
  function sheetHtml(a){
    var cs = (IX.con[a.id] || []).slice().sort(function(x, y){ return (x.status === 'left') - (y.status === 'left') || rank(x) - rank(y); });
    var ac = IX.act[a.id] || [], lead = leadFor(a);
    var nations = (K().nations() || []).map(function(n){ return [n.subdomain, n.display_name]; });
    return '<div class="mk-box" role="dialog" aria-modal="true" aria-label="' + esc(a.name) + '"><div class="mk-hd"><div class="tx"><h2>' + esc(a.name) + '</h2><div class="mk-note">' + esc([KIND1[a.kind], a.province, a.band_number ? 'Band ' + a.band_number : ''].filter(Boolean).join(' \u00b7 ')) + ' ' + stageChip(a) + '</div></div>'
      + '<button class="btn sm" type="button" data-act="mk-log" data-acc="' + esc(a.id) + '">Log activity</button><button class="btn sm ghost" type="button" data-act="mk-close">Close</button></div><div class="mk-body">'
      + '<div class="msg" id="mk-sheet-msg" role="status"></div>'
      + (lead ? '<div class="mk-warn">A reseller submitted this prospect on ' + esc(lead.submitted_date) + ' (' + esc(lead.status) + '). Check the Resellers section before you approach them.</div>' : '')
      + '<div class="card"><h3>Profile</h3><dl class="mk-facts">'
      + fact('Tribal council', esc(a.tribal_council)) + fact('Governing body', esc((a.governing_bodies || []).join(', '))) + fact('Election system', esc(a.election_system))
      + fact('Chief', a.chief ? esc(a.chief) + (a.chief_term_end ? '<div class="mk-note">Term ends ' + esc(a.chief_term_end) + '</div>' : '') : '')
      + fact('Office', esc([a.address, a.postal_code].filter(Boolean).join(' '))) + fact('Phone', a.phone ? (a.do_not_contact ? esc(a.phone) : '<a style="color:var(--accent);" href="tel:' + esc(a.phone.replace(/[^\d+]/g, '')) + '">' + esc(a.phone) + '</a>') : '')
      + fact('Website', link(a.website, String(a.website || '').replace(/^https?:\/\/(www\.)?/i, '').replace(/\/$/, '')))
      + fact('Registered members', a.registered_total != null ? num(a.registered_total) + (a.on_reserve != null ? ' (' + num(a.on_reserve) + ' on reserve)' : '') : '')
      + fact('Homes on reserve (2021)', num(a.homes)) + fact('Member nations', a.member_count ? num(a.member_count) : '') + fact('Source', link(a.source_url, a.kind === 'governing_body' ? 'Member list' : 'Official profile'))
      + '</dl>' + (a.member_count ? '<p style="margin:14px 0 0;"><button class="btn sm ghost" type="button" data-act="mk-members" data-id="' + esc(a.id) + '">Show member nations</button></p>' : '') + '</div>'
      + '<div class="card"><h3><span>Contacts</span><button class="btn sm ghost" type="button" data-act="mk-add-contact" data-acc="' + esc(a.id) + '">Add contact</button></h3>'
      + (cs.length ? cs.map(function(c){ return personHtml(c, a); }).join('') : '<div class="empty">No contacts yet.</div>')
      + (a.contacts_check_note ? '<p class="mk-note">Last website check: ' + esc(a.contacts_check_note) + '</p>' : '') + '</div>'
      + '<div class="card"><h3>Relationship</h3><div class="mk-form">'
      + '<div><label for="mk-s-stage">Stage</label><select id="mk-s-stage">' + opts(STAGES, a.stage) + '</select></div>'
      + '<div><label for="mk-s-owner">Who looks after it</label><input id="mk-s-owner" value="' + esc(a.owner) + '"/></div>'
      + '<div><label for="mk-s-value">Estimated yearly value ($)</label><input id="mk-s-value" type="number" min="0" step="100" value="' + esc(a.estimated_value) + '"/></div>'
      + '<div><label for="mk-s-ref">Referred by</label><input id="mk-s-ref" value="' + esc(a.referred_by) + '"/></div>'
      + '<div><label for="mk-s-sub">Nation on the platform</label><select id="mk-s-sub"><option value="">Not a customer yet</option>' + opts(nations, a.subdomain) + '</select></div>'
      + '<div style="align-self:end;"><label class="mk-check" for="mk-s-dnc"><input type="checkbox" id="mk-s-dnc"' + (a.do_not_contact ? ' checked' : '') + '/>Do not contact</label></div>'
      + '<div class="full"><label for="mk-s-notes">Notes</label><textarea id="mk-s-notes">' + esc(a.notes) + '</textarea></div></div>'
      + '<p style="margin:12px 0 0;"><button class="btn" type="button" data-act="mk-save-acc" data-id="' + esc(a.id) + '">Save relationship</button></p></div>'
      + '<div class="card"><h3>Activity</h3>' + (ac.length ? ac.map(function(x){ return actHtml(x); }).join('') : '<div class="empty">Nothing logged yet.</div>') + '</div></div></div>';
  }
  function rank(c){ for (var i = 0; i < ROLES.length; i++){ if (ROLES[i][0] === c.role) return i; } return 99; }
  function actHtml(x){
    var c = x.contact_id ? byId(S.contacts, x.contact_id) : null;
    return '<div class="mk-person"><div class="tx"><div><b>' + esc(x.subject) + '</b></div><div class="mk-note">' + [esc(x.occurred_on), esc(x.kind === 'stage' ? 'Stage change' : lab(ACTS, x.kind)), c ? 'with ' + esc(c.name || c.title) : '', esc(x.created_by)].filter(Boolean).join(' &middot; ') + '</div>'
      + (x.detail ? '<div style="white-space:pre-wrap;margin-top:4px;">' + esc(x.detail) + '</div>' : '') + (x.outcome ? '<div style="margin-top:4px;">Outcome: ' + esc(x.outcome) + '</div>' : '')
      + (x.follow_up_on ? '<div style="margin-top:4px;">' + (x.follow_up_done_at ? '<span class="mk-chip">Follow-up done</span> ' : '<span class="mk-chip ' + (x.follow_up_on < today() ? 'bad' : 'warn') + '">Follow up ' + esc(x.follow_up_on) + '</span> ') + esc(x.follow_up || '') + '</div>' : '') + '</div>'
      + '<div class="mk-acts">' + (x.follow_up_on && !x.follow_up_done_at ? '<button class="btn sm ghost" type="button" data-act="mk-done" data-id="' + esc(x.id) + '">Mark done</button>' : '')
      + (x.kind !== 'stage' ? '<button class="btn sm ghost" type="button" data-act="mk-del-act" data-id="' + esc(x.id) + '">Delete</button>' : '') + '</div></div>';
  }
  function say(text, ok){ var id = S.open ? 'mk-sheet-msg' : 'mk-msg'; if ($(id)) K().setMsg(id, text, ok ? 'ok' : 'err'); }
  function refresh(){ reindex(); if (S.open) openSheet(S.open); else draw(); }

  async function saveAccount(id){
    var a = acc(id), st = val('mk-s-stage'), sub = val('mk-s-sub') || null, before = a.stage, v = val('mk-s-value');
    var b = { stage: st, owner: val('mk-s-owner') || null, estimated_value: v === '' ? null : Number(v), referred_by: val('mk-s-ref') || null, subdomain: sub, do_not_contact: $('mk-s-dnc').checked, notes: val('mk-s-notes') || null, updated_at: new Date().toISOString() };
    try {
      var r = await write('PATCH', '/crm_accounts?id=eq.' + encodeURIComponent(id), b);
      if (!r.length) throw new Error('not saved');
      Object.assign(a, r[0]);
      if (st !== before){ var s = await write('POST', '/crm_activities', { account_id: id, kind: 'stage', subject: lab(STAGES, before) + ' to ' + lab(STAGES, st), occurred_on: today(), created_by: K().jwtEmail() }); S.acts.unshift(s[0]); }
      K().audit('crm_account_updated', a.name, lab(STAGES, st));
      reindex(); openSheet(id, true); say('Saved.', true);
    } catch (e){ say('Could not save. Check your connection and try again.'); }
  }

  // ---- Small form sheet (contact, activity, organization) -------------------------
  // dlgForm has no select/textarea mix we can rely on here, so this is its own form.
  function form(title, fields, onSave, extra){
    var old = $('mk-dlg'); if (old) old.remove();
    var d = document.createElement('div'); d.id = 'mk-dlg'; d.className = 'mk-sheet'; d.style.cssText = 'z-index:4100;align-items:center;justify-content:center;padding:16px;';
    d.innerHTML = '<div class="mk-box" role="dialog" aria-modal="true" aria-label="' + esc(title) + '" style="max-width:600px;height:auto;max-height:100%;border-radius:14px;background:var(--surface);padding:20px 22px;"><h2 style="font-family:var(--serif);font-weight:400;font-size:22px;margin:0;">' + esc(title) + '</h2><div class="mk-form">'
      + fields.map(function(f){
          var id = 'mk-d-' + f.k, v = f.v == null ? '' : f.v;
          var inp = f.o ? '<select id="' + id + '">' + opts(f.o, v) + '</select>' : f.area ? '<textarea id="' + id + '">' + esc(v) + '</textarea>' : '<input id="' + id + '" type="' + (f.t || 'text') + '" value="' + esc(v) + '"/>';
          return '<div' + (f.full || f.area ? ' class="full"' : '') + '><label for="' + id + '">' + esc(f.l) + '</label>' + inp + '</div>';
        }).join('') + '</div><div class="msg" id="mk-d-msg" role="alert"></div><div class="mk-bar" style="margin:16px 0 0;">' + (extra || '') + '<span class="grow"></span><button class="btn ghost" type="button" data-act="mk-d-cancel">Cancel</button><button class="btn" type="button" data-act="mk-d-save">Save</button></div></div>';
    document.body.appendChild(d);
    _dlg = { save: async function(){
      var o = {}, btn = d.querySelector('[data-act="mk-d-save"]'); fields.forEach(function(f){ o[f.k] = val('mk-d-' + f.k) || null; });
      btn.disabled = true;
      try { var err = await onSave(o); if (err){ K().setMsg('mk-d-msg', err); btn.disabled = false; return; } closeDlg(); refresh(); }
      catch (e){ K().setMsg('mk-d-msg', 'Could not save. Check your connection and try again.'); btn.disabled = false; }
    } };
    var first = d.querySelector('input,select,textarea'); if (first) first.focus();
  }
  var _dlg = null;
  function closeDlg(){ var d = $('mk-dlg'); if (d) d.remove(); _dlg = null; }

  function contactForm(accId, c){
    c = c || { role: 'housing_manager', status: 'unverified', consent: 'published' };
    form(c.id ? 'Edit contact' : 'Add contact', [
      { k: 'name', l: 'Name', v: c.name }, { k: 'title', l: 'Title', v: c.title }, { k: 'role', l: 'Type', o: ROLES, v: c.role }, { k: 'status', l: 'Status', o: CSTATUS, v: c.status },
      { k: 'email', l: 'Email', t: 'email', v: c.email }, { k: 'phone', l: 'Phone', t: 'tel', v: c.phone },
      { k: 'consent', l: 'Permission to contact', o: CONSENT, v: c.consent }, { k: 'verified_on', l: 'Last confirmed', t: 'date', v: c.verified_on || (c.id ? '' : today()) },
      { k: 'source_url', l: 'Where it was posted (web address)', v: c.source_url, full: true }, { k: 'notes', l: 'Notes', v: c.notes, area: true }
    ], async function(o){
      if (!o.name && !o.email && !o.phone) return 'Enter a name, email or phone.';
      if (o.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(o.email)) return 'Check the email address.';
      o.updated_at = new Date().toISOString();
      if (c.id){ var r = await write('PATCH', '/crm_contacts?id=eq.' + c.id, o); if (!r.length) return 'This contact no longer exists.'; Object.assign(c, r[0]); }
      else { o.account_id = accId; o.created_by = K().jwtEmail(); var n = await write('POST', '/crm_contacts', o); S.contacts.push(n[0]); }
      K().audit(c.id ? 'crm_contact_updated' : 'crm_contact_added', acc(accId).name, o.name || o.title || o.email || '');
    }, c.id ? '<button class="btn danger" type="button" data-act="mk-del-contact" data-id="' + esc(c.id) + '">Delete</button>' : '');
  }
  function logForm(accId, contactId){
    var people = [['', 'No one in particular']].concat(current(accId).filter(function(c){ return c.consent !== 'opted_out'; }).map(function(c){ return [c.id, (c.name || 'Department') + (c.title ? ', ' + c.title : '')]; }));
    form('Log activity', [
      { k: 'kind', l: 'Type', o: ACTS, v: 'call' }, { k: 'occurred_on', l: 'Date', t: 'date', v: today() }, { k: 'contact_id', l: 'With', o: people, v: contactId || '', full: true },
      { k: 'subject', l: 'Summary', full: true }, { k: 'detail', l: 'Details', area: true }, { k: 'outcome', l: 'Outcome', full: true },
      { k: 'follow_up_on', l: 'Follow up on', t: 'date' }, { k: 'follow_up', l: 'What to do next' }
    ], async function(o){
      if (!o.subject) return 'Enter a short summary.';
      if (o.follow_up && !o.follow_up_on) return 'Choose a follow-up date.';
      o.occurred_on = o.occurred_on || today(); o.account_id = accId; o.created_by = K().jwtEmail();
      var r = await write('POST', '/crm_activities', o); S.acts.unshift(r[0]);
      S.acts.sort(function(a, b){ return a.occurred_on < b.occurred_on ? 1 : a.occurred_on > b.occurred_on ? -1 : 0; });
      var a = acc(accId);
      if ((a.stage === 'none' || a.stage === 'researching') && ['call', 'email', 'meeting', 'visit', 'letter'].indexOf(o.kind) >= 0){
        var u = await write('PATCH', '/crm_accounts?id=eq.' + encodeURIComponent(accId), { stage: 'contacted', updated_at: new Date().toISOString() }); if (u.length) Object.assign(a, u[0]);
      }
      K().audit('crm_activity_logged', a.name, o.kind + ': ' + o.subject);
    });
  }
  function orgForm(){
    form('Add organization', [{ k: 'name', l: 'Name', full: true }, { k: 'kind', l: 'Type', o: KINDS.map(function(x){ return [x[0], KIND1[x[0]]]; }), v: 'other' }, { k: 'province', l: 'Province or territory', o: [''].concat(uniq(function(a){ return [a.province]; })) }, { k: 'phone', l: 'Phone', t: 'tel' }, { k: 'website', l: 'Website' }, { k: 'address', l: 'Address', full: true }], async function(o){
      if (!o.name) return 'Enter a name.';
      if (S.accounts.some(function(a){ return norm(a.name) === norm(o.name); })) return 'That name is already in the directory.';
      if (o.website && !/^https?:\/\//i.test(o.website)) o.website = 'https://' + o.website;
      o.id = 'x-' + crypto.randomUUID();
      var r = await write('POST', '/crm_accounts', o); S.accounts.push(r[0]); S.accounts.sort(function(a, b){ return a.name.localeCompare(b.name); });
      K().audit('crm_account_added', o.name, KIND1[o.kind]); reindex(); S.tab = 'directory'; openSheet(o.id);
    });
  }

  // ---- Pipeline / follow-ups / contacts ---------------------------------------------
  function pipelineHtml(){
    var cols = STAGES.filter(function(s){ return s[0] !== 'none'; });
    var any = S.accounts.some(function(a){ return a.stage !== 'none'; });
    if (!any) return '<div class="card"><div class="empty">No relationships started. Open a nation in the directory and set its stage, or log a call or email.</div></div>';
    return '<div class="mk-board">' + cols.map(function(s){
      var l = S.accounts.filter(function(a){ return a.stage === s[0]; }), v = l.reduce(function(t, a){ return t + (Number(a.estimated_value) || 0); }, 0);
      return '<div class="mk-col"><h4><span>' + s[1] + '</span><span>' + l.length + '</span></h4>' + (v ? '<div class="mk-note" style="margin-bottom:6px;">' + K().money(v) + ' a year</div>' : '')
        + l.map(function(a){ var t = lastTouch(a.id); return '<button class="mk-link" type="button" data-act="mk-open" data-id="' + esc(a.id) + '">' + esc(a.name) + '<span class="mk-note" style="display:block;font-weight:400;">' + (t ? 'Last activity ' + esc(t) : 'No activity logged') + '</span></button>'; }).join('') + '</div>';
    }).join('') + '</div>';
  }
  function tasksHtml(){
    var l = openTasks();
    return '<div class="card"><h3>Follow-ups</h3>' + (l.length ? l.map(function(x){
      var a = acc(x.account_id); if (!a) return '';
      return '<div class="mk-person"><div class="tx"><div><button class="mk-link" type="button" data-act="mk-open" data-id="' + esc(a.id) + '">' + esc(a.name) + '</button></div><div>' + esc(x.follow_up || x.subject) + '</div><div class="mk-note"><span class="mk-chip ' + (x.follow_up_on < today() ? 'bad' : 'warn') + '">' + (x.follow_up_on < today() ? 'Overdue ' : 'Due ') + esc(x.follow_up_on) + '</span></div></div><div class="mk-acts"><button class="btn sm ghost" type="button" data-act="mk-done" data-id="' + esc(x.id) + '">Mark done</button></div></div>';
    }).join('') : '<div class="empty">Nothing to follow up. Add a follow-up date when you log an activity.</div>') + '</div>';
  }
  function contactsHtml(){
    return '<div class="mk-filters"><div class="wide"><label for="mk-cq">Search contacts</label><input id="mk-cq" type="search" placeholder="Name, title, email or nation" value="' + esc(CF.q) + '"/></div>'
      + sel('mk-c-role', 'Type', 'All', ROLES, CF.role) + sel('mk-c-status', 'Status', 'All', CSTATUS, CF.status) + '</div>'
      + '<div class="mk-bar"><span class="grow" id="mk-ccount" aria-live="polite"></span><button class="btn sm ghost" type="button" data-act="mk-export-contacts">Export CSV</button><button class="btn sm ghost" type="button" data-act="mk-import">Import CSV</button><input type="file" id="mk-file" accept=".csv,text/csv" style="display:none;" aria-label="Contacts CSV file"/></div>'
      + '<div class="card" id="mk-clist"></div><p class="mk-foot">Under Canada\'s anti-spam law, a publicly posted business address can be emailed only about the person\'s work role, and only if the posting doesn\'t say otherwise. Every message must identify you and offer a way to unsubscribe. Mark anyone who asks to stop.</p>';
  }
  function contactRows(){
    var w = norm(CF.q).split(' ').filter(Boolean);
    return S.contacts.filter(function(c){
      var a = acc(c.account_id); if (!a) return false;
      if (CF.role && c.role !== CF.role) return false;
      if (CF.status && c.status !== CF.status) return false;
      var h = norm([c.name, c.title, c.email, a.name].join(' ')); return w.every(function(x){ return h.indexOf(x) >= 0; });
    }).sort(function(x, y){ return acc(x.account_id).name.localeCompare(acc(y.account_id).name) || rank(x) - rank(y); });
  }
  function contactList(){
    var h = $('mk-clist'); if (!h) return; var l = contactRows();
    $('mk-ccount').textContent = num(l.length) + ' found' + (l.length > S.limit ? ', showing ' + S.limit : '');
    h.innerHTML = l.length ? l.slice(0, S.limit).map(function(c){ return personHtml(c, acc(c.account_id), true); }).join('') + (l.length > S.limit ? '<p style="text-align:center;margin:12px 0 0;"><button class="btn ghost" type="button" data-act="mk-more">Show more</button></p>' : '') : '<div class="empty">' + (S.contacts.length ? 'No contacts match.' : 'No contacts yet. Import a CSV, or add one from a nation\'s page.') + '</div>';
  }

  // ---- Updates (monthly agent) --------------------------------------------------------
  function updatesHtml(){
    var run = S.runs[0], n = newSugg(), applied = S.sugg.filter(function(x){ return x.status === 'applied'; }).slice(0, 60);
    var status = !run ? 'The monthly update hasn\'t run yet.' : 'Update for ' + esc(String(run.month).slice(0, 7)) + ': ' + num(run.nations_checked) + ' checked, ' + num(run.directory_changes) + ' directory changes, ' + num(run.suggestions) + ' contact findings' + (run.errors ? ', ' + num(run.errors) + ' could not be read' : '') + (run.finished_at ? '. Finished ' + esc(String(run.finished_at).slice(0, 10)) + '.' : '. Still in progress.');
    return '<div class="card"><h3><span>Monthly update</span><button class="btn sm ghost" type="button" data-act="mk-run">Check the next few now</button></h3><p class="sub" style="margin:6px 0 0;">On the 1st of each month the agent rechecks every nation\'s official profile and website. It updates official details and population on its own. Contact changes wait below for you. Governing body membership and home counts are not checked monthly.</p><p style="font-size:13.5px;margin:10px 0 0;">' + status + '</p></div>'
      + '<div class="card"><h3>To review (' + n.length + ')</h3>' + (n.length ? n.slice(0, S.limit).map(suggHtml).join('') + (n.length > S.limit ? '<p style="text-align:center;margin:12px 0 0;"><button class="btn ghost" type="button" data-act="mk-more">Show more</button></p>' : '') : '<div class="empty">Nothing to review.</div>') + '</div>'
      + (applied.length ? '<div class="card"><h3>Recent directory changes</h3>' + applied.map(suggHtml).join('') + '</div>' : '');
  }
  var FL = { name: 'Name', title: 'Title', email: 'Email', phone: 'Phone', address: 'Office', postal_code: 'Postal code', website: 'Website', chief: 'Chief', chief_term_end: 'Term ends', election_system: 'Election system', tribal_council: 'Tribal council' };
  function suggHtml(x){
    var a = acc(x.account_id); if (!a) return ''; var p = x.payload || {}, c = x.contact_id ? byId(S.contacts, x.contact_id) : null, body = '';
    if (x.kind === 'new_contact') body = '<b>New contact:</b> ' + [p.name, p.title, p.email, p.phone].filter(Boolean).map(esc).join(', ');
    else if (x.kind === 'contact_missing') body = '<b>' + esc(c ? (c.name || c.title) : 'A contact') + '</b> is no longer on the page where they were listed.';
    else body = (x.kind === 'contact_changed' ? '<b>' + esc(c ? (c.name || c.title) : 'Contact') + '</b> changed. ' : '') + Object.keys(p).map(function(k){ return esc(FL[k] || k) + ': ' + esc((p[k] || {}).from || 'blank') + ' to <b>' + esc((p[k] || {}).to || 'blank') + '</b>'; }).join('; ');
    var yes = { new_contact: 'Add', contact_changed: 'Update', contact_missing: 'Mark as left' }[x.kind];
    return '<div class="mk-person"><div class="tx"><div><button class="mk-link" type="button" data-act="mk-open" data-id="' + esc(a.id) + '">' + esc(a.name) + '</button></div><div>' + body + '</div><div class="mk-note">' + [esc(String(x.created_at).slice(0, 10)), link(x.source_url, 'Source')].filter(Boolean).join(' &middot; ') + '</div></div>'
      + (x.status === 'new' ? '<div class="mk-acts"><button class="btn sm" type="button" data-act="mk-accept" data-id="' + esc(x.id) + '">' + yes + '</button><button class="btn sm ghost" type="button" data-act="mk-dismiss" data-id="' + esc(x.id) + '">Dismiss</button></div>' : '') + '</div>';
  }
  async function decide(id, yes){
    var x = byId(S.sugg, id); if (!x || x.status !== 'new') return; var p = x.payload || {}, c = x.contact_id ? byId(S.contacts, x.contact_id) : null;
    try {
      if (yes && x.kind === 'new_contact'){
        var r = await write('POST', '/crm_contacts', { account_id: x.account_id, name: p.name || null, title: p.title || null, role: p.role || 'other', email: p.email || null, phone: p.phone || null, source_url: x.source_url, status: 'unverified', consent: 'published', verified_on: String(x.created_at).slice(0, 10), created_by: K().jwtEmail() }); S.contacts.push(r[0]);
      } else if (yes && c){
        var b = { updated_at: new Date().toISOString() };
        if (x.kind === 'contact_missing') b.status = 'left'; else { Object.keys(p).forEach(function(k){ if (['name', 'title', 'email', 'phone'].indexOf(k) >= 0) b[k] = p[k].to; }); b.verified_on = String(x.created_at).slice(0, 10); if (x.source_url) b.source_url = x.source_url; }
        var u = await write('PATCH', '/crm_contacts?id=eq.' + c.id, b); if (u.length) Object.assign(c, u[0]);
      }
      await write('PATCH', '/crm_suggestions?id=eq.' + id, { status: yes ? 'accepted' : 'dismissed', decided_by: K().jwtEmail(), decided_at: new Date().toISOString() });
      S.sugg = S.sugg.filter(function(y){ return y.id !== id; }); refresh();
    } catch (e){ say('Could not save. Check your connection and try again.'); }
  }
  async function runNow(btn){
    btn.disabled = true; btn.textContent = 'Checking\u2026';
    var msg, ok = false;
    try {
      var r = await K().afetch(K().PBASE + '/functions/v1/crm-directory-refresh', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      var d = await r.json().catch(function(){ return {}; });
      if (r.ok && d.ok){ ok = true; msg = d.checked ? 'Checked ' + d.checked + '. ' + (d.suggestions || 0) + (d.suggestions === 1 ? ' finding' : ' findings') + ' to review.' : 'Another check is already running. Try again in a few minutes.'; await load(); }
      else msg = r.status === 404 ? 'The update agent isn\'t deployed yet.' : (d.error || 'The check failed. Try again in a few minutes.');
    } catch (e){ msg = 'Could not reach the update agent. It may not be deployed yet.'; }
    draw(); K().setMsg('mk-msg', msg, ok ? 'ok' : 'err');
  }

  // ---- Directory load / CSV --------------------------------------------------------------
  async function loadDirectory(btn){
    btn.disabled = true; btn.textContent = 'Loading\u2026';
    try {
      var r = await fetch('data/crm-directory.json', { cache: 'no-cache' }); if (!r.ok) throw new Error('file');
      var d = await r.json(), at = d.retrieved + 'T00:00:00Z';
      // Only official columns are sent, so a reload never touches relationship data.
      for (var i = 0; i < d.accounts.length; i += 200){
        var chunk = d.accounts.slice(i, i + 200).map(function(a){ return Object.assign({ directory_checked_at: at }, a); });
        await write('POST', '/crm_accounts?on_conflict=id', chunk, 'resolution=merge-duplicates,return=minimal');
      }
      K().audit('crm_directory_loaded', '-', d.accounts.length + ' records');
      await load(); draw(); K().setMsg('mk-msg', num(d.accounts.length) + ' records loaded.', 'ok');
    } catch (e){ btn.disabled = false; btn.textContent = 'Load directory'; K().setMsg('mk-msg', 'The directory did not finish loading. Try again; it picks up safely.'); }
  }
  function csvCell(v){ v = v == null ? '' : String(v); if (/^[=+\-@\t\r]/.test(v) && !/^\+?[\d\s().-]+$/.test(v)) v = "'" + v; return /[",\n\r]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v; }
  function download(name, rows){
    var blob = new Blob(['\ufeff' + rows.map(function(r){ return r.map(csvCell).join(','); }).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    var u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(function(){ URL.revokeObjectURL(u); }, 5000);
  }
  function exportDir(){
    var H = ['Name', 'Type', 'Band number', 'Province', 'Tribal council', 'Governing body', 'Election system', 'Chief', 'Address', 'Postal code', 'Phone', 'Website', 'Registered members', 'Homes 2021', 'Relationship', 'Housing contact', 'Housing title', 'Housing email', 'Housing phone', 'Public works contact', 'Public works title', 'Public works email', 'Public works phone', 'Do not contact'];
    download('nations-directory-' + today() + '.csv', [H].concat(filtered().map(function(a){
      var cs = current(a.id).filter(function(c){ return c.consent !== 'opted_out'; }).sort(function(x, y){ return rank(x) - rank(y); });
      var h = cs.filter(function(c){ return /^housing/.test(c.role); })[0] || {}, p = cs.filter(function(c){ return c.role === 'public_works'; })[0] || {};
      return [a.name, KIND1[a.kind], a.band_number, a.province, a.tribal_council, (a.governing_bodies || []).join('; '), a.election_system, a.chief, a.address, a.postal_code, a.phone, a.website, a.registered_total, a.homes, lab(STAGES, a.stage), h.name, h.title, h.email, h.phone, p.name, p.title, p.email, p.phone, a.do_not_contact ? 'Yes' : ''];
    })));
    K().audit('crm_exported', 'directory', filtered().length + ' rows');
  }
  var CH = ['account_id', 'organization', 'name', 'title', 'role', 'email', 'phone', 'status', 'consent', 'source_url', 'verified_on', 'notes'];
  function exportContacts(){
    var l = contactRows();
    download('nation-contacts-' + today() + '.csv', [CH].concat(l.map(function(c){ return CH.map(function(h){ return h === 'organization' ? acc(c.account_id).name : c[h]; }); })));
    K().audit('crm_exported', 'contacts', l.length + ' rows');
  }
  function parseCsv(t){
    var rows = [], row = [], cell = '', q = false; t = t.replace(/^\ufeff/, '');
    for (var i = 0; i < t.length; i++){
      var ch = t[i];
      if (q){ if (ch === '"'){ if (t[i + 1] === '"'){ cell += '"'; i++; } else q = false; } else cell += ch; }
      else if (ch === '"') q = true; else if (ch === ','){ row.push(cell); cell = ''; }
      else if (ch === '\n'){ row.push(cell.replace(/\r$/, '')); rows.push(row); row = []; cell = ''; } else cell += ch;
    }
    if (cell || row.length){ row.push(cell); rows.push(row); } return rows;
  }
  function contactKey(c){ return c.account_id + '|' + (norm(c.name) || norm(c.email) || String(c.phone || '').replace(/\D/g, '')); }
  async function importCsv(file){
    if (!file) return;
    var rows = parseCsv(await file.text()), H = (rows.shift() || []).map(function(h){ return h.trim().toLowerCase(); });
    if (H.indexOf('account_id') < 0 && H.indexOf('organization') < 0){ K().setMsg('mk-msg', 'The file needs an account_id or organization column. Use Export CSV to see the layout.'); return; }
    var byName = {}; S.accounts.forEach(function(a){ byName[norm(a.name)] = a.id; });
    var have = {}; S.contacts.forEach(function(c){ have[contactKey(c)] = 1; });
    var add = [], dup = 0, bad = 0, ok = function(l, v, d){ return l.some(function(x){ return x[0] === v; }) ? v : d; };
    rows.forEach(function(r){
      if (!r.join('').trim()) return; var o = {}; H.forEach(function(h, i){ o[h] = String(r[i] || '').trim().replace(/^'(?=[=+\-@])/, '') || null; });
      var id = acc(o.account_id) ? o.account_id : byName[norm(o.organization)];
      if (!id || !(o.name || o.email || o.phone)){ bad++; return; }
      var c = { account_id: id, name: o.name, title: o.title, role: ok(ROLES, o.role, 'other'), email: o.email, phone: o.phone, status: ok(CSTATUS, o.status, 'unverified'), consent: ok(CONSENT, o.consent, 'none'), source_url: safeUrl(o.source_url) || null, verified_on: /^\d{4}-\d\d-\d\d$/.test(o.verified_on || '') ? o.verified_on : null, notes: o.notes, created_by: K().jwtEmail() };
      var k = contactKey(c); if (have[k]){ dup++; return; } have[k] = 1; add.push(c);
    });
    if (!add.length){ K().setMsg('mk-msg', 'No new contacts in that file. ' + dup + ' already on file, ' + bad + ' could not be matched.'); return; }
    var go = await K().dlgConfirm('Add ' + add.length + ' contacts? ' + dup + ' are already on file and ' + bad + ' could not be matched to an organization; both are skipped.', { title: 'Import contacts', okText: 'Add contacts' }); if (!go) return;
    var n = 0;
    try { for (var i = 0; i < add.length; i += 200){ await write('POST', '/crm_contacts', add.slice(i, i + 200), 'return=minimal'); n += Math.min(200, add.length - i); } }
    catch (e){ await load(); draw(); K().setMsg('mk-msg', n + ' of ' + add.length + ' contacts were added before the connection failed. Import the same file again to add the rest.'); return; }
    K().audit('crm_contacts_imported', file.name, n + ' contacts'); await load(); draw(); K().setMsg('mk-msg', n + ' contacts added.' + (dup || bad ? ' Skipped ' + dup + ' already on file and ' + bad + ' unmatched.' : ''), 'ok');
  }

  // ---- Wiring ------------------------------------------------------------------------------
  function clearF(){ F = { q: '', kind: 'nation', province: '', tc: '', gov: '', elec: '', stage: '', cover: '' }; S.limit = 50; }
  document.addEventListener('click', async function(e){
    if (e.target && e.target.id === 'mk-sheet'){ closeSheet(); return; }
    var el = e.target && e.target.closest ? e.target.closest('[data-act]') : null; if (!el) return;
    var act = el.getAttribute('data-act'); if (act.indexOf('mk-') !== 0) return;
    var id = el.getAttribute('data-id') || '', c, x;
    switch (act){
      case 'mk-tab': S.tab = el.getAttribute('data-tab'); S.limit = 50; draw(); break;
      case 'mk-open': openSheet(id); break;
      case 'mk-close': closeSheet(); break;
      case 'mk-more': S.limit += 100; if (S.tab === 'directory') list(); else if (S.tab === 'contacts') contactList(); else view(); break;
      case 'mk-clear': clearF(); view(); break;
      case 'mk-members': x = acc(id); clearF(); if (x.kind === 'tribal_council') F.tc = x.name; else F.gov = x.name; S.tab = 'directory'; closeSheet(); break;
      case 'mk-export': exportDir(); break;
      case 'mk-export-contacts': exportContacts(); break;
      case 'mk-import': $('mk-file').click(); break;
      case 'mk-load-dir': loadDirectory(el); break;
      case 'mk-add-org': orgForm(); break;
      case 'mk-save-acc': saveAccount(id); break;
      case 'mk-add-contact': contactForm(el.getAttribute('data-acc')); break;
      case 'mk-edit-contact': c = byId(S.contacts, id); if (c) contactForm(c.account_id, c); break;
      case 'mk-verify': c = byId(S.contacts, id); if (!c) break;
        try { x = await write('PATCH', '/crm_contacts?id=eq.' + id, { status: 'verified', verified_on: today(), updated_at: new Date().toISOString() }); Object.assign(c, x[0]); refresh(); } catch (er){ say('Could not save. Check your connection and try again.'); } break;
      case 'mk-del-contact': c = byId(S.contacts, id); closeDlg();
        if (c && await K().dlgConfirm('Delete ' + (c.name || c.title || 'this contact') + '? This can\'t be undone. If they have moved on, set their status to "No longer there" to keep the history.', { title: 'Delete contact', okText: 'Delete' })){
          try { await write('DELETE', '/crm_contacts?id=eq.' + id, null, 'return=minimal'); S.contacts = S.contacts.filter(function(y){ return y.id !== id; }); K().audit('crm_contact_deleted', acc(c.account_id).name, c.name || ''); refresh(); } catch (er){ say('Could not delete. Try again.'); } } break;
      case 'mk-log': logForm(el.getAttribute('data-acc'), id); break;
      case 'mk-done': x = byId(S.acts, id);
        try { c = await write('PATCH', '/crm_activities?id=eq.' + id, { follow_up_done_at: new Date().toISOString() }); Object.assign(x, c[0]); refresh(); } catch (er){ say('Could not save. Check your connection and try again.'); } break;
      case 'mk-del-act': if (await K().dlgConfirm('Delete this activity? This can\'t be undone.', { title: 'Delete activity', okText: 'Delete' })){
          try { await write('DELETE', '/crm_activities?id=eq.' + id, null, 'return=minimal'); S.acts = S.acts.filter(function(y){ return y.id !== id; }); refresh(); } catch (er){ say('Could not delete. Try again.'); } } break;
      case 'mk-accept': decide(id, true); break;
      case 'mk-dismiss': decide(id, false); break;
      case 'mk-run': runNow(el); break;
      case 'mk-d-cancel': closeDlg(); break;
      case 'mk-d-save': if (_dlg) _dlg.save(); break;
    }
  });
  document.addEventListener('keydown', function(e){ if (e.key !== 'Escape' || document.querySelector('.dlg-ov')) return; if ($('mk-dlg')) closeDlg(); else if ($('mk-sheet')) closeSheet(); });
  document.addEventListener('input', function(e){
    var t = e.target; if (!t) return;
    if (t.id === 'mk-q'){ F.q = t.value; S.limit = 50; list(); } else if (t.id === 'mk-cq'){ CF.q = t.value; S.limit = 50; contactList(); }
  });
  document.addEventListener('change', function(e){
    var t = e.target; if (!t) return;
    if (t.id === 'mk-file'){ importCsv(t.files && t.files[0]); t.value = ''; return; }
    if (!t.getAttribute || !t.getAttribute('data-mkf')) return;
    S.limit = 50; var k = t.id.replace('mk-f-', '');
    if (t.id.indexOf('mk-f-') === 0){ F[k] = t.value; list(); } else { CF[t.id.replace('mk-c-', '')] = t.value; contactList(); }
  });
})();
