/* ============================================================
 * ai-assistant.js — CLFN Housing Suite
 * AI chat panel + draft-note assist via Supabase Edge Function
 *
 * Load order: ... housing-init.js → THIS FILE
 *
 * Exposes globals:
 *   toggleAIChat()   — open / close the floating chat panel
 *   aiDraftNote()    — auto-draft approval notes for current app + action
 *   aiSendMessage()  — send the typed chat message
 * ============================================================ */

'use strict';

var _aiHistory   = [];
var _aiPanelOpen = false;

var AI_EDGE_URL  = (window.SUPABASE_URL || '') + '/functions/v1/ai-chat';

// ── Core: call Edge Function ─────────────────────────────────────────────────
// Sends the signed-in user's access token (the Edge Function verifies the JWT
// and that the caller is active staff). Falls back to the anon key only if no
// session is present, which the function will reject with 401.
function _aiCall(payload) {
  var token = (window.HOUSING_SESSION && window.HOUSING_SESSION.accessToken)
    || window.SUPABASE_ANON || '';
  return fetch(AI_EDGE_URL, {
    method:  'POST',
    headers: {
      'Content-Type':  'application/json',
      'Authorization': 'Bearer ' + token,
    },
    body: JSON.stringify(payload),
  }).then(function(r) { return r.json(); });
}

// ── Draft Note ───────────────────────────────────────────────────────────────
// Called by the "Draft with AI" button inside the approval modal.
function aiDraftNote() {
  if (window.CLFN_MODULES && !CLFN_MODULES.isEnabled('ai_assistant')) {
    showToast('AI Assistant is disabled for this nation.', { type: 'error' }); return;
  }
  var app = window._currentScorecardApp;
  if (!app) { showToast('No application selected.', { type: 'error' }); return; }

  var action = (window._pendingApprovalAction || {}).action || '';
  var unitEl  = document.getElementById('approvalModal_unit_display');
  var unit    = unitEl ? unitEl.textContent.trim() : '';

  var btn = document.getElementById('ai_draft_btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Drafting…'; }

  _aiCall({
    type:    'draft',
    message: 'Draft the note.',
    context: {
      app:    app,
      action: action,
      unit:   unit,
      role:   window._effectiveRole || window.currentRole || '',
      nation: (window.NATION_CONFIG && (NATION_CONFIG.display_name || NATION_CONFIG.short)) || '',
    },
    history: [],
  }).then(function(data) {
    if (data.error) throw new Error(data.error);
    var notesEl = document.getElementById('approvalModal_notes');
    if (notesEl) { notesEl.value = data.reply; notesEl.focus(); }
  }).catch(function(err) {
    showToast('AI draft failed: ' + err.message, { type: 'error' });
  }).finally(function() {
    if (btn) { btn.disabled = false; btn.innerHTML = '<span style="color:var(--yellow)">✦</span> Draft with AI'; }
  });
}

// ── Chat Panel: self-inject ──────────────────────────────────────────────────
// housing.html ships the panel as static markup, but the assistant button is in
// the shared header on every page that loads housing-init.js. Self-inject the
// panel (idempotent) so the AI works on any page that loads this script, not
// just the ones with the static markup -- mirrors how the TIC / reno
// questionnaire inject their own modals.
function _ensureAIPanel() {
  if (document.getElementById('ai_chat_panel')) return;
  if (!document.body) return;
  var natSub = (window.NATION_CONFIG && (NATION_CONFIG.display_name || NATION_CONFIG.name)) || '';
  var wrap = document.createElement('div');
  wrap.id = 'ai_chat_panel';
  wrap.style.cssText = 'display:none;position:fixed;bottom:calc(24px + env(safe-area-inset-bottom, 0px));right:24px;width:360px;max-height:520px;background:var(--surface);border:1px solid var(--border);border-radius:16px;box-shadow:0 24px 60px rgba(0,0,0,0.5);z-index:1200;flex-direction:column;overflow:hidden;';
  wrap.innerHTML = ''
    + '<div style="background:var(--surface);padding:14px 18px;border-bottom:1px solid var(--border);display:flex;align-items:center;justify-content:space-between;flex-shrink:0;">'
    +   '<div style="display:flex;align-items:center;gap:8px;">'
    +     '<span style="color:var(--yellow);font-size:16px;">✦</span>'
    +     '<div>'
    +       '<div style="font-family:\'DM Serif Display\',serif;font-size:15px;color:var(--text);">AI Assistant</div>'
    +       '<div style="font-size:11px;color:var(--muted);">' + natSub + '</div>'
    +     '</div>'
    +   '</div>'
    +   '<button onclick="closeAIChat()" style="background:none;border:none;color:var(--muted);width:28px;height:28px;border-radius:6px;cursor:pointer;font-size:20px;line-height:1;display:flex;align-items:center;justify-content:center;">✕</button>'
    + '</div>'
    + '<div id="ai_chat_messages" style="flex:1;overflow-y:auto;padding:16px;display:flex;flex-direction:column;"></div>'
    + '<div id="ai_report_row" style="padding:6px 14px 0;flex-shrink:0;display:none;">'
    +   '<button type="button" id="ai_report_issue" onclick="_aiReportIssue()" style="background:none;border:none;color:var(--muted);font-size:11.5px;text-decoration:underline;cursor:pointer;padding:3px 0;font-family:var(--sans);">🛟 Report an issue to a person</button>'
    + '</div>'
    + '<div style="padding:12px 14px;border-top:1px solid var(--border);display:flex;gap:8px;flex-shrink:0;">'
    +   '<textarea id="ai_chat_input" rows="2" placeholder="Ask anything about applications, units, or policy..." style="flex:1;background:var(--bg);border:1px solid var(--border);border-radius:8px;padding:8px 12px;font-size:13px;color:var(--text);font-family:var(--sans);resize:none;outline:none;line-height:1.4;min-height:48px;max-height:140px;overflow-y:auto;" oninput="this.style.height=\'auto\';this.style.height=Math.min(this.scrollHeight,140)+\'px\'"></textarea>'
    +   '<button id="ai_chat_send" onclick="aiSendMessage()" class="btn btn-primary" style="flex-shrink:0;align-self:flex-end;">Send</button>'
    + '</div>';
  document.body.appendChild(wrap);
  // Bind Enter-to-send on the freshly injected input (the static-panel binding
  // in the DOMContentLoaded handler below only catches housing.html's markup).
  var inp = wrap.querySelector('#ai_chat_input');
  if (inp) inp.addEventListener('keydown', function(e) {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aiSendMessage(); }
  });
}

// Make the chat panel draggable by its header bar (mouse + touch via Pointer
// Events). Idempotent per panel element (static panel on housing.html, injected
// elsewhere). The panel is anchored bottom-right by inline style; on first drag
// we switch to left/top so it can move anywhere, clamped into the viewport.
function _aiMakeDraggable() {
  var panel = document.getElementById('ai_chat_panel');
  if (!panel) return;
  var header = panel.firstElementChild;           // the dark title bar
  if (!header || panel.dataset.aiDragWired) return;
  panel.dataset.aiDragWired = '1';
  header.style.cursor = 'move';
  header.style.touchAction = 'none';              // drag the panel, don't scroll the page
  header.style.userSelect = 'none';
  var drag = null;
  header.addEventListener('pointerdown', function (e) {
    var tgt = e.target;
    if (tgt && tgt.closest && tgt.closest('button,a,input,textarea,select')) return; // let the ✕ etc. work
    var r = panel.getBoundingClientRect();
    panel.style.left = r.left + 'px'; panel.style.top = r.top + 'px';
    panel.style.right = 'auto';       panel.style.bottom = 'auto';
    drag = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width, h: r.height };
    try { header.setPointerCapture(e.pointerId); } catch (_) {}
    e.preventDefault();
  });
  header.addEventListener('pointermove', function (e) {
    if (!drag) return;
    var m = 8;
    var maxL = Math.max(m, window.innerWidth  - drag.w - m);
    var maxT = Math.max(m, window.innerHeight - drag.h - m);
    panel.style.left = Math.min(Math.max(e.clientX - drag.dx, m), maxL) + 'px';
    panel.style.top  = Math.min(Math.max(e.clientY - drag.dy, m), maxT) + 'px';
  });
  function _end(e) { drag = null; try { header.releasePointerCapture(e.pointerId); } catch (_) {} }
  header.addEventListener('pointerup', _end);
  header.addEventListener('pointercancel', _end);
}

// ── Chat Panel: open / close / toggle ────────────────────────────────────────
function openAIChat() {
  if (window.CLFN_MODULES && !CLFN_MODULES.isEnabled('ai_assistant')) return;
  _ensureAIPanel();
  var panel = document.getElementById('ai_chat_panel');
  if (panel) panel.style.display = 'flex';
  _aiMakeDraggable();
  _aiPanelOpen = true;
  var _lb = document.getElementById('ai_launcher'); if (_lb) _lb.style.display = 'none';  // hide the FAB while open
  // The "Report an issue" affordance is shown only when the Help & Support
  // module is on for this nation (it routes into the support ticket pipeline).
  var supportOn = (typeof moduleOn !== 'function') || moduleOn('support');
  var reportRow = document.getElementById('ai_report_row');
  if (reportRow) reportRow.style.display = supportOn ? '' : 'none';
  // Greet once. Guard on an existing greeting node so repeated opens (while no
  // message has been sent yet) don't stack duplicate greetings.
  if (_aiHistory.length === 0 && !document.getElementById('ai_greeting')) {
    _appendAIMessage('assistant', 'Hi! I can help you look up applications, check unit availability, or answer housing policy questions. What do you need?'
      + (supportOn ? '\n\nIf something is broken or you need a person, use **Report an issue** below.' : ''), 'ai_greeting');
  }
  setTimeout(function() {
    var inp = document.getElementById('ai_chat_input');
    if (inp) inp.focus();
  }, 80);
}

function closeAIChat() {
  var panel = document.getElementById('ai_chat_panel');
  if (panel) panel.style.display = 'none';
  _aiPanelOpen = false;
  _aiEnsureLauncher();                                   // bring the FAB back
}

function toggleAIChat() {
  _aiPanelOpen ? closeAIChat() : openAIChat();
}

// ── Floating launcher (bottom-right FAB) ─────────────────────────────────────
// The ✦ AI assistant also lives as a round launcher in the bottom-right corner
// (mirrors the admin assistant FAB). Shown when the AI chat feature is on and a
// staff session is active; hidden while the panel itself is open (the panel has
// its own ✕). Idempotent + self-removing so the gate applies live. ai-assistant.js
// loads only on staff pages, so this never appears on the member/contractor portals.
function _aiLauncherOn() {
  var signedIn = (typeof HOUSING_SESSION !== 'undefined' && HOUSING_SESSION && HOUSING_SESSION.accessToken);
  if (!signedIn) return false;                           // not on the login screen
  if (typeof window.aiFeatureOn === 'function') return !!window.aiFeatureOn('chat');
  return !!(window.CLFN_MODULES && CLFN_MODULES.isEnabled && CLFN_MODULES.isEnabled('ai_assistant'));
}
// The nation's logo for the launcher, resolved like the app header: the cached
// theme logo first, then the saved theme, then NATION_CONFIG. Never a hardcoded
// nation literal; '' falls back to the ✦ glyph.
function _aiLauncherLogo() {
  try { var c = sessionStorage.getItem('clfn_logo_cache'); if (c) return c; } catch (e) {}
  var t = (window._appSettings && window._appSettings.theme && window._appSettings.theme.logo);
  if (t) return t;
  if (window.NATION_CONFIG && window.NATION_CONFIG.logo) return window.NATION_CONFIG.logo;
  return '';
}
function _aiEnsureLauncher() {
  var existing = document.getElementById('ai_launcher');
  if (!_aiLauncherOn()) { if (existing && existing.remove) existing.remove(); return; }
  var logo = _aiLauncherLogo();
  var inner = logo
    ? '<img src="' + logo + '" alt="AI Assistant" style="width:38px;height:38px;object-fit:contain;display:block;pointer-events:none;">'
    : '<span style="color:var(--dark);font-size:24px;line-height:1;">✦</span>';
  if (existing) {
    existing.innerHTML = inner;                          // keep the logo fresh if the theme loaded after inject
    existing.style.display = _aiPanelOpen ? 'none' : 'flex';
    return;
  }
  if (!document.body) return;
  var b = document.createElement('button');
  b.id = 'ai_launcher';
  b.type = 'button';
  b.title = 'AI Assistant';
  b.setAttribute('aria-label', 'Open AI Assistant');
  b.setAttribute('style', 'position:fixed;right:20px;bottom:calc(20px + env(safe-area-inset-bottom, 0px));z-index:1190;width:56px;height:56px;padding:0;border-radius:50%;border:1px solid var(--border);background:var(--surface);cursor:pointer;display:flex;align-items:center;justify-content:center;box-shadow:var(--shadow);overflow:hidden;');
  b.innerHTML = inner;
  b.onclick = openAIChat;
  document.body.appendChild(b);
  if (_aiPanelOpen) b.style.display = 'none';
  _aiWatchCards();
  _aiSyncLauncherToCards();
}
window.showAILauncher = _aiEnsureLauncher;

// Keep the launcher off the full-screen cards. Every big card (Edit Unit, TIC,
// Maintenance Request, Capital Project, Contractor card, ...) is a .tic-shell
// whose footer ends in the bottom-right corner, right under this FAB, so it
// covered Save on iPad- and laptop-width screens. Hide the FAB (visibility,
// so it doesn't fight the display toggle above) while any .tic-shell is on
// screen. One rAF-throttled observer covers every card, however it opens or
// closes (inline display, .is-open class, or innerHTML).
function _aiCardOpen() {
  var shells = document.querySelectorAll('.tic-shell');
  for (var i = 0; i < shells.length; i++) {
    if (shells[i].getClientRects().length && getComputedStyle(shells[i]).visibility !== 'hidden') return true;
  }
  return false;
}
function _aiSyncLauncherToCards() {
  var b = document.getElementById('ai_launcher');
  if (!b) return;
  var vis = _aiCardOpen() ? 'hidden' : '';
  if (b.style.visibility === vis) return;   // no write -> no mutation -> no observer loop
  b.style.visibility = vis;
  b.style.pointerEvents = vis ? 'none' : '';
}
function _aiWatchCards() {
  if (window._aiCardObserver || typeof MutationObserver === 'undefined' || !document.body) return;
  var queued = false;
  window._aiCardObserver = new MutationObserver(function() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(function() { queued = false; _aiSyncLauncherToCards(); });
  });
  window._aiCardObserver.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['style', 'class'] });
}

// ── Report an issue (unified assistant) ──────────────────────────────────────
// The ✦ AI assistant is the single staff help surface: besides answering data /
// how-to / policy questions, it hands off to the Help & Support ticket form so
// staff can report a problem to a person — carrying this conversation along as
// the ticket transcript. Reuses the support widget's whole pipeline (form +
// insert + email + platform-inbox forward), so there's no duplicate ticket UI.
window._aiReportIssue = function(){
  var transcript = _aiHistory.map(function(m){
    return { role: (m.role === 'user' ? 'user' : 'assistant'), text: m.content };
  });
  if (typeof window.openSupportTicket === 'function') { window.openSupportTicket({ transcript: transcript }); return; }
  if (typeof window.openSupportWidget === 'function') { window.openSupportWidget(); return; }
  if (typeof showToast === 'function') showToast('Reporting an issue is not available on this page.', { type: 'info' });
};

// ── Chat: send a message ─────────────────────────────────────────────────────
function aiSendMessage() {
  var inp = document.getElementById('ai_chat_input');
  if (!inp) return;
  var msg = inp.value.trim();
  if (!msg) return;
  inp.value = '';

  _appendAIMessage('user', msg);
  _aiHistory.push({ role: 'user', content: msg });

  var sendBtn = document.getElementById('ai_chat_send');
  if (sendBtn) sendBtn.disabled = true;
  _appendAIMessage('assistant', '…', 'ai_typing_msg');

  // Flatten SOW cache into an array for context. _sowCache[unitId] is a wrapper
  // { sows:[...] } — one entry PER SOW — so we must iterate .sows, not read
  // fields off the wrapper. Surface the real approval state incl. the
  // system_approved flag (auto-approval via RFQ award, distinct from a manual
  // ED sign-off) so the assistant doesn't mislabel it as "ED Approved".
  var sowList = [];
  try {
    var sowCache = window._sowCache || {};
    Object.keys(sowCache).forEach(function(uid) {
      var wrap = sowCache[uid];
      if (!wrap || typeof wrap !== 'object') return;
      var arr = Array.isArray(wrap.sows) ? wrap.sows : (Array.isArray(wrap) ? wrap : []);  // [] not [wrap] — a wrapper lacking .sows must not be pushed as a bogus SOW (matches council-dashboard)
      arr.forEach(function(s) {
        if (!s || typeof s !== 'object') return;
        var items = Array.isArray(s.items) ? s.items
                  : Array.isArray(s.sow_items) ? s.sow_items
                  : Array.isArray(s.line_items) ? s.line_items : [];
        var total = (typeof s.amount === 'number' ? s.amount : parseFloat(s.amount)) ||
                    items.reduce(function(sum, i) {
                      return sum + (parseFloat(i.cost || i.amount || i.total || 0) || 0);
                    }, 0);
        var status = s.approval_status || '';
        // Resolve the CONTRACTOR name. assignedToName is the in-house crew
        // member, so for a contractor-assigned job the name lives on contractor_name/
        // contractor, or must be looked up from the registry by contractorId.
        var contractorName = s.contractor_name || s.contractor || '';
        if (!contractorName && s.contractorId && Array.isArray(window._contractors)) {
          var _ct = window._contractors.filter(function(c){ return String(c.id) === String(s.contractorId); })[0];
          if (_ct) contractorName = _ct.name || '';
        }
        if (!contractorName && s.assignedTeam === 'contractor') contractorName = s.assignedToName || '';
        sowList.push({
          unit_id:          uid,
          project_number:   s.project_number || '',
          contractor:       contractorName,
          contractor_id:    s.contractorId || '',
          assigned_to_name: s.assignedToName || '',
          assigned_team:    s.assignedTeam || '',
          approval_status:  status,
          approved:         (status === 'ed_approved' || status === 'hm_approved' || status === 'completed'),
          system_approved:  !!s.system_approved,   // auto-approved via RFQ award, NOT a manual ED sign-off
          approved_via_rfq: !!s.approved_via_rfq,
          total:            total,
          item_count:       items.length
        });
      });
    });
  } catch(e) { console.warn('[AI] SOW build error:', e); }

  var ctx = {
    role:        window._effectiveRole || window.currentRole || '',
    // The nation's housing policy text, so chat can answer policy questions and
    // cite it. The ai-chat function also reads the policy live server-side as a
    // fallback, so this stays current even if _appSettings is stale.
    policyText:  (typeof _aiPolicyText === 'function') ? _aiPolicyText() : '',
    // The nation's Support FAQ, so the unified assistant answers help / how-to
    // from it. The ai-chat function also reads it live server-side (authoritative);
    // this is the fallback hint, mirroring policyText.
    faqText:     (window._supportFaq != null ? String(window._supportFaq)
                  : ((window._appSettings && window._appSettings.support_faq) || '')),
    // Nation identity so the assistant speaks as THIS nation (OCAP / multi-
    // nation), never a hardcoded one. Falls back server-side if absent.
    nation:      (window.NATION_CONFIG && (NATION_CONFIG.display_name || NATION_CONFIG.name)) || '',
    nationShort: (window.NATION_CONFIG && (NATION_CONFIG.short || NATION_CONFIG.display_name)) || '',
    // Local-time context so "today"/"yesterday" in activity reports use the
    // nation's calendar day, not UTC (an evening report was rolling into the
    // next UTC day and showing almost no activity).
    localDate:   (function(){ var d=new Date(); return d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2); })(),
    tzOffsetMin: new Date().getTimezoneOffset(),
    tzName:      (function(){ try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch(e){ return ''; } })(),
    apps:        (window.applications  || []).map(function(a) {
      return {
        id: a.id, fn: a.fn, ln: a.ln, status: a.status,
        score: a.score || a.total_score, tier: a.tier,
        bedrooms: a.bed_req || a.bedrooms, household_size: a.household_size || a.adults,
        app_type: a.appType || a.app_type || a.type,  // loaded apps use camelCase appType (sbLoadApplications mapper)
        assignedUnit: a.assignedUnit, assignedAddress: a.assignedAddress,
        submittedAt: a.submittedAt,
        reserve: a.reserve,
        living_situation: a.livingSituation || undefined,   // own_home | family_on_reserve (doubled up) | renting_off_reserve | temporary_shelter | no_fixed_address | other
        deceased: a.deceased || undefined,
        bcr_ineligible: (typeof appIsBcrIneligible === 'function' && appIsBcrIneligible(a)) || undefined,
      };
    }),
    units:       (window.housingUnits  || []).map(function(u) {
      return {
        id: u.id, address: (u.num ? u.num + ' ' + u.street : u.address || u.unit_address),
        bedrooms: u.bedrooms, bathrooms: u.bathrooms, type: u.type,
        status: u.status, accessible: u.accessible, isElders: u.isElders,
        funder: u.funder, assignedTo: u.assignedTo, assignedName: u.assignedName,
      };
    }),
    sows:        sowList,
    // Nation's OWN approved/completed work-item cost history, rolled up by
    // category + description so the assistant can answer "what's our average
    // cost to replace an exterior door?" from real past jobs (median + range +
    // N). Same in-app aggregation as the Maintenance Request cost hint; OCAP-
    // safe (nothing new leaves the nation). Gated like sows server-side.
    workItemCosts: (typeof _sowWorkItemCostSummary === 'function') ? _sowWorkItemCostSummary() : [],
    rfqs:        Object.keys(window._rfqCache || {}).map(function(id) {
      var r = window._rfqCache[id] || {};
      var d = r.data || {};
      return {
        id: id,
        unit_id: r.sow_unit_id || '',
        sow_project_number: r.sow_project_number || '',
        status: r.status || '',
        awarded_contractor_id: r.awarded_contractor_id || '',
        award_amount: r.award_amount || d.award_amount || 0,
        contract_number: d.contract_number || '',
        created_at: r.created_at
      };
    }),
    contractors: (window._contractors || []).map(function(c) {
      return { name: c.name, trade: c.trade, phone: c.phone, email: c.email, status: c.status };
    }),
    renoProgress: (function() {
      var rp = window._renoProgress || {};
      return Object.keys(rp).map(function(uid) {
        var d = rp[uid];
        return { unit_id: uid, overallPct: d.overallPct || 0, phases: d.phases || [] };
      });
    }()),
    // Capital projects (loaded on projects.html only — elsewhere the model
    // falls back to the query_database tool's housing_projects table).
    projects: (window._prjProjects || []).map(function(p) {
      var d = (p && typeof p.data === 'object' && p.data) || {};
      var expenses = d.expenses || [];
      var ms = d.milestones || [];
      var lots = (window._prjLots || []).filter(function(l){ return l.project_id === p.id; });
      return {
        id: p.id,
        project_number: p.project_number || '',
        name: p.name || '',
        type: p.type || '',
        status: p.status || '',
        funding_source: p.funding_source || '',
        po_number: d.poNumber || '',
        budget: p.budget != null ? Number(p.budget) : null,
        spent: expenses.reduce(function(s, e){ return s + (Number(e.amount) || 0); }, 0),
        milestones_done: ms.filter(function(m){ return m.done; }).length,
        milestones_total: ms.length,
        lots_total: lots.length,
        units_delivered: lots.filter(function(l){ return l.unit_id; }).length,
        start_date: p.start_date || null,
        target_date: p.target_date || null,
        allocated: !!d.allocation,
      };
    }),
  };

  _aiCall({
    type:    'chat',
    message: msg,
    context: ctx,
    history: _aiHistory.slice(0, -1),
  }).then(function(data) {
    if (data.error) throw new Error(data.error);
    _removeTyping();
    // Never surface a bare empty / "(no response)" bubble -- give something useful.
    var reply = (data.reply == null ? '' : String(data.reply)).trim();
    if (!reply || reply === '(no response)') {
      reply = 'I could not put together an answer for that one. Try rephrasing, or ask about a specific unit, applicant, or contractor (for example, "which maintenance requests are assigned to <contractor>?").';
    }
    _appendAIMessage('assistant', reply);
    _aiHistory.push({ role: 'assistant', content: reply });
  }).catch(function(err) {
    _removeTyping();
    _appendAIMessage('assistant', 'Sorry, something went wrong: ' + err.message);
  }).finally(function() {
    if (sendBtn) sendBtn.disabled = false;
  });
}

// ── Helpers ──────────────────────────────────────────────────────────────────
function _removeTyping() {
  var t = document.getElementById('ai_typing_msg');
  if (t) t.remove();
}

// Safe minimal Markdown -> HTML for assistant bubbles (the model answers in
// Markdown; raw text shows literal ** and - ). HTML is escaped FIRST so model
// output can't inject markup; newlines are preserved by the bubble's pre-wrap.
function _aiMdToHtml(text) {
  var s = String(text == null ? '' : text);
  s = s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  s = s.replace(/^[ \t]*[-*][ \t]+/gm, '• ');           // line-start bullets -> glyph
  s = s.replace(/\*\*([^\n*]+)\*\*/g, '<strong>$1</strong>'); // **bold**
  s = s.replace(/`([^\n`]+)`/g, '<code>$1</code>');          // `inline code`
  return s;
}
function _appendAIMessage(role, text, id) {
  var msgs = document.getElementById('ai_chat_messages');
  if (!msgs) return;

  var wrap   = document.createElement('div');
  var isUser = role === 'user';
  wrap.style.cssText = 'display:flex;flex-direction:column;' +
    (isUser ? 'align-items:flex-end;' : 'align-items:flex-start;') +
    'margin-bottom:8px;';
  if (id) wrap.id = id;

  // Assistant replies may include ```chart {json}``` blocks — pull them out and
  // render real charts; the bubble keeps the surrounding prose.
  var charts = [];
  var displayText = text;
  if (!isUser && typeof text === 'string') {
    displayText = text.replace(/```chart\s*([\s\S]*?)```/g, function (_m, json) {
      try { charts.push(JSON.parse(json.trim())); return ''; }
      catch (e) { return _m; }   // leave unparseable blocks as text
    }).trim();
  }
  // No explicit chart blocks? Derive charts from any count/breakdown tables so
  // visuals appear without needing the ai-chat function redeploy.
  if (!isUser && !charts.length) charts = _aiDeriveChartSpecs(text).slice(0, 8);

  var bubble = document.createElement('div');
  bubble.style.cssText = [
    'max-width:85%;padding:9px 13px;border-radius:12px;font-size:13px;',
    'line-height:1.5;white-space:pre-wrap;word-break:break-word;',
    isUser
      ? 'background:var(--yellow);color:var(--dark);border-bottom-right-radius:3px;'
      : 'background:var(--bg);border:1px solid var(--border);color:var(--text);border-bottom-left-radius:3px;',
  ].join('');
  if (isUser) bubble.textContent = displayText;             // user input: never interpret markup
  else bubble.innerHTML = _aiMdToHtml(displayText);         // assistant: light markdown

  if (displayText || !charts.length) wrap.appendChild(bubble);
  charts.forEach(function (spec) { _aiRenderChart(wrap, spec); });

  // Export-to-PDF affordance on substantive assistant replies (reports etc.).
  if (!isUser && id !== 'ai_typing_msg' && id !== 'ai_greeting' && ((displayText && displayText.length > 60) || charts.length)) {
    var pdfBtn = document.createElement('button');
    pdfBtn.type = 'button';
    pdfBtn.textContent = '⬇ Export PDF';
    pdfBtn.style.cssText = 'align-self:flex-start;margin-top:6px;background:none;border:1px solid var(--border);color:var(--muted);border-radius:6px;font-size:11px;font-weight:700;padding:3px 9px;cursor:pointer;font-family:var(--sans);';
    pdfBtn.addEventListener('click', function(){ _aiExportReplyPdf(text); });
    wrap.appendChild(pdfBtn);
  }

  msgs.appendChild(wrap);
  msgs.scrollTop = msgs.scrollHeight;
}

// ── Charts (lazy-loaded Chart.js, CSP-allowed cdnjs) ──────────────────────────
function _aiLoadChartJs(cb) {
  if (window.Chart) { cb(); return; }
  if (window._aiChartCbs) { window._aiChartCbs.push(cb); return; }
  window._aiChartCbs = [cb];
  var s = document.createElement('script');
  s.src = 'https://cdnjs.cloudflare.com/ajax/libs/Chart.js/4.4.1/chart.umd.min.js';
  s.onload  = function () { (window._aiChartCbs || []).forEach(function (f) { try { f(); } catch (e) {} }); window._aiChartCbs = null; };
  s.onerror = function () { window._aiChartCbs = null; };
  document.head.appendChild(s);
}

// Chart palette. The lead colour is the nation's themed accent, resolved at
// RENDER time via _themeAccentHex() (Chart.js draws to canvas and can't read a
// CSS var(), so the token form won't work here); the rest are fixed categorical
// hues. Falls back to CLFN's registered yellow if the theme helper isn't loaded.
var _AI_CHART_BASE = ['#3b82f6','#22c55e','#f59e0b','#ef4444','#a855f7','#06b6d4','#ec4899','#84cc16','#f97316','#94a3b8','#14b8a6'];
function _aiChartPalette() {
  var accent = (typeof window._themeAccentHex === 'function' && window._themeAccentHex()) || '#F8E41A';
  return [accent].concat(_AI_CHART_BASE);
}

// ── Word cloud (notes/theme analytics) ───────────────────────────────────────
// wordcloud2.js is lazy-loaded from cdnjs (already CSP-allowlisted). The AI
// emits {"type":"wordcloud","title":"...","words":[{"text":"leak","weight":12}]}
// and we render it to a canvas (and to PNG for the PDF export).
function _aiLoadWordCloud(cb) {
  if (window.WordCloud) { cb(); return; }
  if (window._aiWcCbs) { window._aiWcCbs.push(cb); return; }
  window._aiWcCbs = [cb];
  var s = document.createElement('script');
  s.src = 'https://cdnjs.cloudflare.com/ajax/libs/wordcloud2.js/1.2.0/wordcloud2.min.js';
  s.onload  = function () { (window._aiWcCbs || []).forEach(function (f) { try { f(); } catch (e) {} }); window._aiWcCbs = null; };
  s.onerror = function () { window._aiWcCbs = null; };
  document.head.appendChild(s);
}
// Normalize a wordcloud spec's words into wordcloud2's [word, weight] list.
function _aiWordList(spec) {
  var words = spec.words || spec.list || [];
  var out = [];
  words.forEach(function (w) {
    if (Array.isArray(w)) { if (w[0]) out.push([String(w[0]), Number(w[1]) || 1]); }
    else if (w && typeof w === 'object') {
      var t = w.text || w.word || w.label;
      var wt = w.weight || w.count || w.value || 1;
      if (t) out.push([String(t), Number(wt) || 1]);
    }
  });
  return out;
}
// Draw a word cloud onto `canvas`. cb (optional) fires when rendering finishes
// (used by the PDF exporter, since wordcloud2 draws asynchronously).
function _aiDrawWordCloud(canvas, spec, cb) {
  _aiLoadWordCloud(function () {
    if (!window.WordCloud) { if (cb) cb(false); return; }
    var list = _aiWordList(spec);
    if (!list.length) { if (cb) cb(false); return; }
    var maxW = list.reduce(function (m, p) { return Math.max(m, p[1]); }, 1);
    var pal = _aiChartPalette(), ci = 0;
    var minFont = 13, maxFont = Math.min(64, Math.max(28, canvas.width / 9));
    if (cb) {
      var done = false;
      var finish = function (ok) { if (done) return; done = true; if (cb) cb(ok); };
      canvas.addEventListener('wordcloudstop', function h() { canvas.removeEventListener('wordcloudstop', h); finish(true); });
      setTimeout(function () { finish(true); }, 1200); // fallback if the event never fires
    }
    try {
      window.WordCloud(canvas, {
        list: list,
        gridSize: Math.round(canvas.width / 90),
        weightFactor: function (w) { return minFont + (w / maxW) * (maxFont - minFont); },
        fontFamily: 'DM Sans, Helvetica, sans-serif',
        color: function () { return pal[(ci++) % pal.length]; },
        backgroundColor: '#ffffff',
        rotateRatio: 0.3, rotationSteps: 2,
        drawOutOfBound: false, shrinkToFit: true
      });
    } catch (e) { if (cb) cb(false); }
  });
}

function _aiRenderChart(wrap, spec) {
  if (!spec || !spec.type) return;
  var holder = document.createElement('div');
  holder.style.cssText = 'background:var(--surface);border:1px solid var(--border);border-radius:10px;padding:10px;margin-top:8px;width:85%;max-width:100%;box-sizing:border-box;';
  var canvas = document.createElement('canvas');
  // Word cloud uses wordcloud2.js, not Chart.js.
  if (spec.type === 'wordcloud') {
    if (spec.title) {
      var wcTitle = document.createElement('div');
      wcTitle.textContent = spec.title;
      wcTitle.style.cssText = 'font-weight:700;color:#111;font-size:13px;margin-bottom:6px;text-align:center;';
      holder.appendChild(wcTitle);
    }
    canvas.width = 560; canvas.height = 300;
    canvas.style.cssText = 'width:100%;height:auto;max-height:300px;';
    holder.appendChild(canvas);
    wrap.appendChild(holder);
    _aiDrawWordCloud(canvas, spec, null);
    return;
  }
  canvas.style.cssText = 'width:100%;max-height:280px;';
  holder.appendChild(canvas);
  wrap.appendChild(holder);
  _aiLoadChartJs(function () {
    if (!window.Chart) { holder.textContent = 'Chart unavailable.'; return; }
    var isPie = spec.type === 'pie' || spec.type === 'doughnut';
    var labels = spec.labels || [];
    try {
      var pal = _aiChartPalette();
      var datasets = (spec.datasets || []).map(function (d, i) {
        var color = isPie
          ? labels.map(function (_l, k) { return pal[k % pal.length]; })
          : pal[i % pal.length];
        return Object.assign({
          backgroundColor: color,
          borderColor: isPie ? '#fff' : color,
          borderWidth: isPie ? 1 : (spec.type === 'line' ? 2 : 1),
          fill: spec.type === 'line' ? false : undefined
        }, d);
      });
      new window.Chart(canvas.getContext('2d'), {
        type: spec.type,
        data: { labels: labels, datasets: datasets },
        options: {
          responsive: true, maintainAspectRatio: false,
          plugins: {
            title:  { display: !!spec.title, text: spec.title || '', color: '#111' },
            legend: { display: isPie || (spec.datasets || []).length > 1, labels: { color: '#333' } }
          },
          scales: isPie ? {} : { x: { ticks: { color: '#333' } }, y: { ticks: { color: '#333' }, beginAtZero: true } }
        }
      });
    } catch (e) { holder.textContent = 'Could not render chart.'; }
  });
}

// ── Export an assistant reply as a branded PDF ───────────────────────────────
function _aiLoadScript(src, cb){ var s=document.createElement('script'); s.src=src; s.onload=cb; s.onerror=cb; document.head.appendChild(s); }
function _aiLoadPdfLibs(cb){
  // Delegates to the shared lazy-loader in shared.js (single implementation).
  // Preserves the old behaviour of always calling cb (the caller re-checks
  // window.jspdf before use), matching _aiLoadScript's onerror=cb semantics.
  window.loadJsPdf({ autotable: true }).then(function(){ cb(); }, function(){ cb(); });
}
// Render a chart spec to a PNG data URL via an offscreen Chart.js canvas.
function _aiChartToImage(spec, cb){
  // Word cloud renders via wordcloud2.js (asynchronous — wait for completion).
  if (spec && spec.type === 'wordcloud') {
    var wcCanvas = document.createElement('canvas'); wcCanvas.width = 700; wcCanvas.height = 360;
    _aiDrawWordCloud(wcCanvas, spec, function (ok) {
      if (!ok) { cb(null); return; }
      try { cb(wcCanvas.toDataURL('image/png')); } catch (e) { cb(null); }
    });
    return;
  }
  _aiLoadChartJs(function(){
    if (!window.Chart) { cb(null); return; }
    try {
      var canvas = document.createElement('canvas'); canvas.width = 700; canvas.height = 350;
      var isPie = spec.type === 'pie' || spec.type === 'doughnut';
      var labels = spec.labels || [];
      var pal = _aiChartPalette();
      var datasets = (spec.datasets || []).map(function (d, i) {
        var color = isPie ? labels.map(function (_l, k) { return pal[k % pal.length]; }) : pal[i % pal.length];
        return Object.assign({ backgroundColor: color, borderColor: isPie ? '#fff' : color, borderWidth: 1 }, d);
      });
      var chart = new window.Chart(canvas.getContext('2d'), {
        type: spec.type, data: { labels: labels, datasets: datasets },
        options: { animation: false, responsive: false, plugins: { title: { display: !!spec.title, text: spec.title || '' }, legend: { display: isPie || (spec.datasets || []).length > 1 } } }
      });
      var img = canvas.toDataURL('image/png'); chart.destroy(); cb(img);
    } catch (e) { cb(null); }
  });
}
function _aiPdfClean(s){
  return String(s == null ? '' : s)
    // eslint-disable-next-line no-misleading-character-class -- intentionally strips emoji code points + the variation selector (U+FE0F) individually
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{2190}-\u{21FF}\u{FE0F}]/gu, '')
    .replace(/\*/g, '').replace(/`/g, '').replace(/•/g, '').trim();   // strip all emphasis asterisks (leave underscores: new_housing etc. are real)
}
// Parse "#RRGGBB" to an [r,g,b] array for jsPDF draw/fill colors; grey fallback.
function _aiHexToRgb(hex){
  var h = String(hex == null ? '' : hex).replace('#', '');
  if (h.length === 3) h = h.replace(/(.)/g, '$1$1');
  var n = parseInt(h, 16);
  if (isNaN(n) || h.length !== 6) return [210, 210, 210];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
// Parse a number out of a markdown cell (handles $, %, commas).
function _aiParseNum(s){ if (s == null) return null; var m = String(s).replace(/[$,%\s]/g,'').match(/-?\d+(\.\d+)?/); return m ? parseFloat(m[0]) : null; }
// Markdown tables in order, each tagged with the nearest preceding heading.
function _aiMarkdownTables(md){
  var lines = String(md||'').split('\n'), out = [], lastHeading = '', i = 0;
  while (i < lines.length){
    var raw = (lines[i]||'').trim();
    var h = raw.match(/^#{1,6}\s+(.+)$/);
    if (h){ lastHeading = _aiPdfClean(h[1]); i++; continue; }
    if (raw.charAt(0) === '|'){
      var tbl = [];
      while (i < lines.length && (lines[i]||'').trim().charAt(0) === '|'){
        var cells = (lines[i]||'').trim().replace(/^\||\|$/g,'').split('|').map(function(c){ return c.trim(); });
        if (!cells.every(function(c){ return /^:?-{2,}:?$/.test(c) || c===''; })) tbl.push(cells);
        i++;
      }
      if (tbl.length >= 2) out.push({ header: tbl[0], rows: tbl.slice(1), title: lastHeading });
      continue;
    }
    i++;
  }
  return out;
}
// Turn a count/breakdown table into a bar-chart spec (or null if it isn't one).
function _aiTableToChartSpec(header, rows, title){
  if (!header || header.length < 2 || !rows || rows.length < 2) return null;
  var valCol = -1, valHeader = '';
  for (var c = 1; c < header.length; c++){
    if (/%|percent/i.test(header[c]||'')) continue;
    var nums = 0;
    rows.forEach(function(r){ if (_aiParseNum(r[c]) != null) nums++; });
    if (nums >= Math.ceil(rows.length * 0.6)) { valCol = c; valHeader = header[c]; break; }
  }
  if (valCol === -1) return null;
  var labels = [], data = [];
  rows.forEach(function(r){
    var label = _aiPdfClean(r[0]||'');
    if (!label || /^total\b/i.test(label)) return;
    var v = _aiParseNum(r[valCol]);
    if (v == null) return;
    labels.push(label); data.push(v);
  });
  if (labels.length < 2 || labels.length > 14) return null;
  return { type:'bar', title: _aiPdfClean(title || header[0] || ''), labels: labels, datasets: [{ label: _aiPdfClean(valHeader) || 'Count', data: data }] };
}
function _aiDeriveChartSpecs(md){
  return _aiMarkdownTables(md).map(function(t){ return _aiTableToChartSpec(t.header, t.rows, t.title); }).filter(Boolean);
}

function _aiExportReplyPdf(md){
  if (typeof md !== 'string' || !md.trim()) return;
  var explicit = [];
  var work = md.replace(/```chart\s*([\s\S]*?)```/g, function (_m, json) {
    try { explicit.push(JSON.parse(json.trim())); return '\n@@CHART' + (explicit.length - 1) + '@@\n'; }
    catch (e) { return ''; }
  }).replace(/```[\s\S]*?```/g, '');   // drop other code fences (ASCII bars etc.)
  // If the model didn't emit explicit charts, derive one per count table.
  var tableSpecs = explicit.length ? [] : _aiDeriveChartSpecs(work);
  _aiLoadPdfLibs(function () {
    if (!(window.jspdf && window.jspdf.jsPDF)) { if (typeof showToast==='function') showToast('PDF library failed to load.', { type:'error' }); return; }
    var allSpecs = explicit.concat(tableSpecs);
    var images = new Array(allSpecs.length).fill(null);
    var pending = allSpecs.length;
    function go(){ _aiBuildReplyPdf(work, images.slice(0, explicit.length), images.slice(explicit.length)); }
    if (!pending) { go(); return; }
    allSpecs.forEach(function (spec, i) {
      _aiChartToImage(spec, function (img) { images[i] = img; if (--pending === 0) go(); });
    });
  });
}
function _aiBuildReplyPdf(work, explicitImages, tableImages){
  var jsPDF = window.jspdf.jsPDF;
  var doc = new jsPDF({ orientation:'portrait', unit:'mm', format:'letter' });
  var pageW = doc.internal.pageSize.getWidth(), pageH = doc.internal.pageSize.getHeight();
  var margin = 16, y = 16, contentW = pageW - margin * 2;
  var nation = nationDisplay();
  var tm = work.match(/^#\s+(.+)$/m); var title = tm ? _aiPdfClean(tm[1]) : 'Report';
  var today = new Date().toISOString().slice(0, 10);

  // Branded header: the nation logo (resolved like the app header / finance
  // PDFs) + nation name + title + generated date, over a theme-accent rule.
  var logo = '';
  try { logo = sessionStorage.getItem('clfn_logo_cache') || ''; } catch (e) {}
  if (!logo) logo = (window._appSettings && _appSettings.theme && _appSettings.theme.logo)
    || (window.NATION_CONFIG && NATION_CONFIG.logo) || '';
  var top = 15, hx = margin;
  if (logo) { try { doc.addImage(logo, 'PNG', margin, top, 18, 18); hx = margin + 22; } catch (e) { hx = margin; } }
  doc.setFont('helvetica','bold'); doc.setFontSize(12); doc.setTextColor(30);
  doc.text(nation + ' Housing', hx, top + 5);
  doc.setFontSize(16); doc.setTextColor(20);
  doc.text(title, hx, top + 12);
  doc.setFont('helvetica','normal'); doc.setFontSize(9); doc.setTextColor(120);
  doc.text('Generated ' + today, hx, top + 17);
  y = top + 21;
  var acc = (typeof window._themeAccentHex === 'function' && window._themeAccentHex()) || '';
  var argb = acc ? _aiHexToRgb(acc) : null;
  if (argb) { doc.setDrawColor(argb[0], argb[1], argb[2]); doc.setLineWidth(0.8); }
  else { doc.setDrawColor(210); doc.setLineWidth(0.4); }
  doc.line(margin, y, pageW - margin, y); doc.setLineWidth(0.2); y += 6;
  doc.setTextColor(25);

  function ensure(h){ if (y + h > pageH - 16) { doc.addPage(); y = 16; } }
  var lines = work.split('\n'), i = 0, _tblCount = 0;
  while (i < lines.length){
    var raw = (lines[i] || '').trim();
    if (!raw){ i++; continue; }
    var cm = raw.match(/^@@CHART(\d+)@@$/);
    if (cm){
      var img = explicitImages[parseInt(cm[1], 10)];
      if (img){ var iw = Math.min(contentW, 150), ih = iw * 0.5; ensure(ih + 4); try { doc.addImage(img, 'PNG', margin, y, iw, ih); } catch(e){} y += ih + 5; }
      i++; continue;
    }
    if (raw.charAt(0) === '|'){
      var tbl = [];
      while (i < lines.length && (lines[i]||'').trim().charAt(0) === '|'){
        var cells = (lines[i]||'').trim().replace(/^\||\|$/g, '').split('|').map(function (c){ return _aiPdfClean(c); });
        if (!cells.every(function (c){ return /^:?-{2,}:?$/.test(c) || c === ''; })) tbl.push(cells);
        i++;
      }
      if (tbl.length){
        ensure(12);
        doc.autoTable({ startY:y, head:[tbl[0]], body:tbl.slice(1), theme:'striped',
          styles:{ fontSize:8, cellPadding:2 },
          headStyles:{ fillColor:[17,17,15], textColor: window._themeAccentHex(), fontStyle:'bold', fontSize:8 },
          margin:{ left:margin, right:margin } });
        y = doc.lastAutoTable.finalY + 5;
        // Derived chart for this count table (when the model didn't emit one).
        if (tableImages && tableImages.length && _aiTableToChartSpec(tbl[0], tbl.slice(1), '')) {
          var tci = tableImages[_tblCount++];
          if (tci){ var tw = Math.min(contentW, 140), th = tw * 0.5; ensure(th + 4); try { doc.addImage(tci, 'PNG', margin, y, tw, th); } catch(e){} y += th + 5; }
        }
      }
      continue;
    }
    var h = raw.match(/^(#{1,3})\s+(.+)$/);
    if (h){
      var lvl = h[1].length, sz = lvl === 1 ? 14 : lvl === 2 ? 12 : 10.5;
      ensure(sz * 0.6 + 4); y += lvl === 1 ? 2 : 3;
      doc.setFont('helvetica','bold'); doc.setFontSize(sz); doc.text(_aiPdfClean(h[2]), margin, y);
      y += sz * 0.5; doc.setFont('helvetica','normal'); doc.setFontSize(10);
      i++; continue;
    }
    // A line that is ENTIRELY bold (**Section title**) is a section header -
    // render it bold instead of leaking the asterisks into the body text.
    var bh = raw.match(/^\*\*(.+?)\*\*:?\s*$/);
    if (bh){
      var bt = _aiPdfClean(bh[1]);
      if (bt){ ensure(10); y += 2; doc.setFont('helvetica','bold'); doc.setFontSize(11); doc.text(bt, margin, y); y += 6; doc.setFont('helvetica','normal'); doc.setFontSize(10); }
      i++; continue;
    }
    var isList = /^[-*]\s+/.test(raw) || /^\d+\.\s+/.test(raw);
    var isQuote = raw.charAt(0) === '>';
    var txt = _aiPdfClean(raw.replace(/^[-*>]\s*/, '').replace(/^\d+\.\s*/, ''));
    if (!txt){ i++; continue; }
    doc.setFont('helvetica', isQuote ? 'italic' : 'normal'); doc.setFontSize(10);
    var wrapped = doc.splitTextToSize((isList ? '• ' : '') + txt, contentW);
    ensure(wrapped.length * 5); doc.text(wrapped, margin, y); y += wrapped.length * 5 + 1;
    doc.setFont('helvetica','normal');
    i++;
  }
  var pages = doc.internal.getNumberOfPages();
  for (var p = 1; p <= pages; p++){
    doc.setPage(p); doc.setFontSize(8); doc.setTextColor(150);
    doc.text(nation + ' Housing', margin, pageH - 8);
    doc.text('Page ' + p + ' of ' + pages, pageW - margin, pageH - 8, { align:'right' });
  }
  doc.save(nation.replace(/[^a-zA-Z0-9]+/g, '_') + '_Report_' + today + '.pdf');
}

// ── Keyboard: Enter to send ───────────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', function() {
  var inp = document.getElementById('ai_chat_input');
  if (inp) {
    inp.addEventListener('keydown', function(e) {
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); aiSendMessage(); }
    });
  }
});

// ── Boot the bottom-right launcher ───────────────────────────────────────────
// Module/role state hydrates after login, so (like the support launcher) run a
// few idempotent passes; _syncAIHeaderBtn() also calls window.showAILauncher()
// so the FAB appears/disappears in lockstep with the header AI button.
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _aiEnsureLauncher);
else _aiEnsureLauncher();
try { window.addEventListener('load', _aiEnsureLauncher); } catch (e) {}
setTimeout(_aiEnsureLauncher, 1500);
setTimeout(_aiEnsureLauncher, 4000);

// ── Write Letter with AI (Document Library) ──────────────────────────────────
// Invoked by the "Write Letter with AI" button the DocLibrary renders when
// opts.aiLetters is set (tenant & unit libraries). Drafts a professional
// resident letter GROUNDED in the nation's housing policy, lets staff review
// and edit it, then saves it as a branded PDF back into that same library via
// the ctx.saveFile() hook the DocLibrary provides.
var _aiLetterCtx = null;
// Last in-progress draft, snapshotted on close so an accidental/early close of
// the SAME entity doesn't lose the drafted letter; cleared once saved.
var _aiLetterDraft = null;
var _AI_LETTER_PURPOSES = [
  'General correspondence',
  'Payment / arrears reminder',
  'Lease / occupancy matter',
  'Maintenance / repair follow-up',
  'Inspection notice or result',
  'Policy clarification',
  'Notice / warning',
  'Welcome / move-in',
  'Other'
];

function _aiPolicyText() {
  var p = (window._appSettings && window._appSettings.housing_policy) || null;
  if (p && typeof p === 'object') return String(p.text || '');
  if (typeof p === 'string') return p;
  return '';
}

function _aiLetterEnsureModal() {
  if (document.getElementById('ai_letter_modal')) return;
  if (!document.body) return;
  var purposeOpts = _AI_LETTER_PURPOSES.map(function(p){ return '<option>' + p + '</option>'; }).join('');
  var wrap = document.createElement('div');
  wrap.id = 'ai_letter_modal';
  wrap.style.cssText = 'display:none;position:fixed;inset:0;z-index:1300;background:rgba(0,0,0,.55);align-items:flex-start;justify-content:center;overflow-y:auto;padding:24px 14px;';
  wrap.innerHTML =
    '<div style="background:var(--surface);border:1px solid var(--border);border-radius:16px;max-width:720px;width:100%;box-shadow:0 24px 60px rgba(0,0,0,0.5);overflow:hidden;margin:auto;">'
    + '<div style="background:var(--dark);padding:14px 18px;border-bottom:2px solid var(--yellow);display:flex;align-items:center;justify-content:space-between;">'
    +   '<div style="display:flex;align-items:center;gap:8px;"><span style="color:var(--yellow);font-size:16px;">✦</span><span id="ai_letter_title" style="font-family:\'DM Serif Display\',serif;font-size:16px;color:#fff;">Write a Letter or Email with AI</span></div>'
    +   '<button type="button" onclick="_aiLetterClose()" style="background:none;border:1px solid #444;color:#ccc;width:28px;height:28px;border-radius:6px;cursor:pointer;">✕</button>'
    + '</div>'
    + '<div style="padding:18px;max-height:calc(100vh - 160px);overflow-y:auto;">'
    +   '<div id="ai_letter_policywarn" style="display:none;background:var(--warn-amber-bg);color:var(--warn-amber-text);border:1px solid var(--warn-amber-border);border-radius:8px;padding:8px 12px;font-size:12px;margin-bottom:12px;"></div>'
    +   '<div class="f" style="margin-bottom:10px;"><label>Format</label><select id="ai_letter_format" onchange="_aiLetterSyncFormat()">'
    +     '<option value="letter">Letter — formal, saved as a branded PDF</option>'
    +     '<option value="email">Email — copy &amp; paste into your mail app</option>'
    +   '</select></div>'
    +   '<div style="display:grid;grid-template-columns:1fr 1fr;gap:12px;">'
    +     '<div class="f"><label>Recipient name</label><input type="text" id="ai_letter_recipient" placeholder="Full name"/></div>'
    +     '<div class="f"><label>Re: / Address</label><input type="text" id="ai_letter_address" placeholder="Unit address or subject"/></div>'
    +     '<div class="f"><label>Purpose</label><select id="ai_letter_purpose">' + purposeOpts + '</select></div>'
    +     '<div class="f"><label>Tone</label><select id="ai_letter_tone"><option value="professional">Professional</option><option value="warm">Warm / supportive</option><option value="firm">Firm</option></select></div>'
    +   '</div>'
    +   '<div class="f" style="margin-top:4px;"><label>What should the letter say? (the situation / details)</label>'
    +     '<textarea id="ai_letter_details" rows="4" placeholder="Describe the situation and anything the letter must mention. The AI grounds the letter in the housing policy." style="width:100%;box-sizing:border-box;"></textarea></div>'
    +   '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:4px;">'
    +     '<button type="button" id="ai_letter_gen_btn" class="btn btn-primary btn-sm" onclick="_aiLetterGenerate()"><span style="color:var(--dark);">✦</span> Generate letter</button>'
    +     '<span id="ai_letter_status" style="font-size:12px;color:var(--muted);"></span>'
    +   '</div>'
    +   '<div id="ai_letter_result_wrap" style="display:none;margin-top:16px;border-top:1px solid var(--border);padding-top:14px;">'
    +     '<div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin-bottom:6px;">'
    +       '<label id="ai_letter_result_lbl" style="font-size:12px;font-weight:700;color:var(--text);">Draft &mdash; review &amp; edit</label>'
    +       '<span style="font-size:11px;color:var(--muted);">Grounded in the housing policy</span>'
    +     '</div>'
    +     '<textarea id="ai_letter_result" rows="14" style="width:100%;box-sizing:border-box;font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px;line-height:1.5;"></textarea>'
    +     '<div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:10px;">'
    +       '<button type="button" class="btn btn-ghost btn-sm" onclick="_aiLetterGenerate()">↻ Regenerate</button>'
    +       '<button type="button" id="ai_letter_copy_btn" class="btn btn-primary btn-sm" onclick="_aiLetterCopy()">📋 Copy</button>'
    +       '<button type="button" id="ai_letter_save_btn" class="btn btn-ghost btn-sm" onclick="_aiLetterSavePdf()">📄 Save as PDF to documents</button>'
    +       '<span id="ai_letter_copied" style="font-size:12px;color:var(--success,#15803d);display:none;">Copied!</span>'
    +     '</div>'
    +   '</div>'
    + '</div>'
    + '</div>';
  document.body.appendChild(wrap);
  // Close only on a genuine backdrop click. We require the mousedown to ALSO
  // have started on the backdrop -- otherwise selecting text inside the letter
  // body (mousedown in the textarea, mouseup drifting onto the backdrop) fires
  // a "click" on the overlay and was closing the modal, discarding the draft.
  var _downOnBackdrop = false;
  wrap.addEventListener('mousedown', function(e){ _downOnBackdrop = (e.target === wrap); });
  wrap.addEventListener('click', function(e){ if (e.target === wrap && _downOnBackdrop) _aiLetterClose(); });
}

window.aiWriteLetter = function(ctx) {
  if (window.CLFN_MODULES && !CLFN_MODULES.isEnabled('ai_assistant')) {
    if (typeof showToast === 'function') showToast('AI Assistant is disabled for this nation.', {type:'error'});
    return;
  }
  _aiLetterCtx = ctx || {};
  _aiLetterEnsureModal();
  var modal = document.getElementById('ai_letter_modal');
  if (!modal) return;
  // Prefill + reset.
  var rec = document.getElementById('ai_letter_recipient'); if (rec) rec.value = _aiLetterCtx.recipientName || '';
  var adr = document.getElementById('ai_letter_address');   if (adr) adr.value = _aiLetterCtx.address || '';
  var det = document.getElementById('ai_letter_details');   if (det) det.value = '';
  var res = document.getElementById('ai_letter_result');    if (res) res.value = '';
  var rw  = document.getElementById('ai_letter_result_wrap');if (rw) rw.style.display = 'none';
  var st  = document.getElementById('ai_letter_status');    if (st) st.textContent = '';
  var fmt = document.getElementById('ai_letter_format');    if (fmt) fmt.value = (_aiLetterCtx.format === 'email') ? 'email' : 'letter';
  var warn = document.getElementById('ai_letter_policywarn');
  if (warn) {
    if (!_aiPolicyText().trim()) {
      warn.textContent = 'No housing policy text is set yet, so the letter will not cite specific policy. Add it in Settings → Housing policy.';
      warn.style.display = '';
    } else { warn.style.display = 'none'; }
  }
  // Recover an in-progress draft from a prior (possibly accidental) close of the
  // SAME entity, so a half-written or drafted letter isn't lost.
  var d = _aiLetterDraft;
  if (d && d.entityType === _aiLetterCtx.entityType && String(d.entityId) === String(_aiLetterCtx.entityId)
      && (Date.now() - (d.t || 0) < 60 * 60 * 1000) && (d.result || d.details)) {
    if (rec && d.recipient) rec.value = d.recipient;
    if (adr && d.address)   adr.value = d.address;
    if (det) det.value = d.details || '';
    var purp = document.getElementById('ai_letter_purpose'); if (purp && d.purpose) purp.value = d.purpose;
    var tn   = document.getElementById('ai_letter_tone');    if (tn && d.tone) tn.value = d.tone;
    if (fmt && d.format) fmt.value = d.format;
    if (res && d.result) { res.value = d.result; if (rw) rw.style.display = ''; }
    if (st) st.textContent = 'Restored your in-progress draft.';
  }
  if (typeof window._aiLetterSyncFormat === 'function') window._aiLetterSyncFormat();
  modal.style.display = 'flex';
};

// Reflect the chosen Format (Letter vs Email) in the modal's labels and which
// actions make sense. Email -> copy & paste is primary, no PDF-to-documents.
window._aiLetterSyncFormat = function() {
  var fmt = (document.getElementById('ai_letter_format') || {}).value || 'letter';
  var isEmail = (fmt === 'email');
  var set = function(id, txt){ var e = document.getElementById(id); if (e) e.textContent = txt; };
  set('ai_letter_title',      isEmail ? 'Write an Email with AI' : 'Write a Letter with AI');
  set('ai_letter_gen_btn',    ''); // rebuilt below to keep the ✦ glyph
  var gen = document.getElementById('ai_letter_gen_btn');
  if (gen) gen.innerHTML = '<span style="color:var(--dark);">✦</span> ' + (isEmail ? 'Generate email' : 'Generate letter');
  set('ai_letter_result_lbl', isEmail ? 'Draft email — review & edit' : 'Draft letter — review & edit');
  var det = document.getElementById('ai_letter_details');
  if (det) det.placeholder = 'Describe the situation and anything the ' + (isEmail ? 'email' : 'letter') + ' must mention. The AI grounds it in the housing policy.';
  // Save-as-PDF files a branded letter into the documents; it isn't meaningful
  // for an email, so hide it there (Copy is the primary email action).
  var saveBtn = document.getElementById('ai_letter_save_btn');
  if (saveBtn) saveBtn.style.display = (isEmail || !(_aiLetterCtx && typeof _aiLetterCtx.saveFile === 'function')) ? 'none' : '';
  var copyBtn = document.getElementById('ai_letter_copy_btn');
  if (copyBtn) copyBtn.classList.toggle('btn-primary', true);
};

// Copy the drafted text to the clipboard. Falls back to a manual select when the
// async Clipboard API isn't available (older/insecure contexts).
window._aiLetterCopy = function() {
  var res = document.getElementById('ai_letter_result');
  var text = res ? (res.value || '') : '';
  if (!text.trim()) { if (typeof showToast === 'function') showToast('Nothing to copy yet.', {type:'error'}); return; }
  var flash = function(){
    var c = document.getElementById('ai_letter_copied');
    if (c) { c.style.display = ''; setTimeout(function(){ try { c.style.display = 'none'; } catch(e){} }, 1800); }
  };
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(flash, function(){ try { res.focus(); res.select(); document.execCommand('copy'); flash(); } catch(e){} });
      return;
    }
  } catch(e) {}
  try { res.focus(); res.select(); document.execCommand('copy'); flash(); }
  catch(e) { if (typeof showToast === 'function') showToast('Could not copy — select the text and copy manually.', {type:'info'}); }
};

// ── Reusable "Draft note with AI" for any notes box ──────────────────────────
// aiDraftNoteInline(target, ctx): take the staff's rough text in the textarea
// (or a short typed prompt when it's empty) and rewrite it as a concise, policy-
// grounded professional note, placed back in the box. ctx: { recordType,
// recordName, recordContext (string or fn), btnId }.
window.aiDraftNoteInline = function(target, ctx) {
  if (window.CLFN_MODULES && !CLFN_MODULES.isEnabled('ai_assistant')) {
    if (typeof showToast === 'function') showToast('AI Assistant is disabled for this nation.', {type:'error'});
    return;
  }
  var el = (typeof target === 'string') ? document.getElementById(target) : target;
  if (!el) return;
  ctx = ctx || {};
  var _seed = (el.value || '').trim();
  // Empty box: capture a short seed via the app's OWN branded prompt (showPrompt,
  // token-styled) instead of window.prompt — the browser's native, unbrandable
  // chrome. showPrompt is async, so defer the AI call until it resolves; a box
  // that already has text runs immediately.
  if (!_seed) {
    if (typeof window.showPrompt === 'function') {
      window.showPrompt({
        title: '✦ Draft note with AI',
        message: 'What should this note say? A few words is fine — the AI will write it up.',
        placeholder: 'e.g. approved, in good standing, follow up in 30 days',
        confirmText: 'Draft it',
        required: true
      }).then(function(v){
        v = (v || '').trim();
        if (v) _aiRunDraftNote(el, ctx, v);
      });
    } else if (typeof window.prompt === 'function') {   // fallback if the helper isn't loaded
      var typed = (window.prompt('What should this note say? A few words is fine — the AI will write it up.') || '').trim();
      if (typed) _aiRunDraftNote(el, ctx, typed);
    }
    return;
  }
  _aiRunDraftNote(el, ctx, _seed);
};

// Run the AI draft-note call for a resolved seed string. Shared by the
// empty-box branded-prompt path and the has-text path in aiDraftNoteInline.
function _aiRunDraftNote(el, ctx, rough) {
  ctx = ctx || {};
  var resolve = function(v){ return (typeof v === 'function') ? v() : v; };
  var btn = ctx.btnId ? document.getElementById(ctx.btnId) : null;
  var prev = btn ? btn.innerHTML : '';
  if (btn) { btn.disabled = true; btn.innerHTML = '…'; }   // compact so it fits the in-box icon button
  _aiCall({
    type: 'note',
    message: rough,
    context: {
      nation:        (window.NATION_CONFIG && (NATION_CONFIG.display_name || NATION_CONFIG.short)) || 'the First Nation',
      recordType:    resolve(ctx.recordType) || 'housing record',
      recordName:    resolve(ctx.recordName) || '',
      recordContext: resolve(ctx.recordContext) || '',
      policyText:    _aiPolicyText(),
      role:          window._effectiveRole || window.currentRole || ''
    },
    history: []
  }).then(function(data){
    if (data.error) throw new Error(data.error);
    var out = (data.reply || '').trim();
    if (out) {
      el.value = out;
      try { el.dispatchEvent(new Event('input', { bubbles: true })); } catch(e){}
      try { el.focus(); } catch(e){}
    }
  }).catch(function(err){
    if (typeof showToast === 'function') showToast('AI note failed: ' + (err && err.message || err), {type:'error'});
  }).finally(function(){
    if (btn) { btn.disabled = false; btn.innerHTML = prev; }
  });
}

// Insert a "✦ Draft with AI" button right after a notes textarea and wire it.
// Idempotent per target id; no-op when the box is absent or the AI "notes"
// capability is turned off for `moduleKey` (Settings -> Nation -> AI Features).
// `moduleKey` names the matrix module (applications/tenants/inspections/
// maintenance/contractors/projects); omit it only for a box with no module home.
window.aiAttachNoteButton = function(targetId, ctx, moduleKey) {
  try {
    if (typeof window.aiFeatureOn === 'function') {
      if (!window.aiFeatureOn('notes', moduleKey)) return;
    } else if (window.CLFN_MODULES && !CLFN_MODULES.isEnabled('ai_assistant')) { return; }
    var el = document.getElementById(targetId);
    if (!el) return;
    var id = targetId + '_ai_btn';
    if (document.getElementById(id)) return;
    if (!el.parentNode) return;
    // Put the AI trigger INSIDE the note box: wrap the textarea in a relative
    // container and float a small sparkle icon in its bottom-right corner,
    // instead of a full "Draft with AI" button below it. Idempotent -- reuse an
    // existing wrap so re-renders don't double-wrap.
    var wrap = (el.parentNode.classList && el.parentNode.classList.contains('ai-note-wrap')) ? el.parentNode : null;
    if (!wrap) {
      wrap = document.createElement('div');
      wrap.className = 'ai-note-wrap';
      wrap.style.cssText = 'position:relative;display:block;';
      el.parentNode.insertBefore(wrap, el);
      wrap.appendChild(el);
    }
    try { el.style.paddingRight = '42px'; } catch(_p){}   // keep typed text clear of the icon
    var b = document.createElement('button');
    b.type = 'button'; b.id = id;
    b.innerHTML = '✦';
    b.title = 'Draft this note with AI from what you typed (or a short prompt)';
    b.setAttribute('aria-label', 'Draft this note with AI');
    // Soft accent chip (yellow-light bg + accent-ink glyph) so the sparkle reads
    // clearly on the light note box -- the old surface+yellow glyph was washed out.
    b.style.cssText = 'position:absolute;bottom:8px;right:8px;width:30px;height:30px;padding:0;border:1px solid var(--yellow-mid);border-radius:8px;background:var(--yellow-light);color:var(--accent-ink);font-size:16px;line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center;z-index:2;';
    b.onclick = function(){ var c = (typeof ctx === 'function') ? ctx() : (ctx || {}); c.btnId = id; window.aiDraftNoteInline(el, c); };
    wrap.appendChild(b);
  } catch(e) { /* never break the host render */ }
};

window._aiLetterClose = function(skipSnapshot) {
  var m = document.getElementById('ai_letter_modal');
  if (!m) return;
  // Snapshot the in-progress draft so reopening (same entity) can restore it.
  if (!skipSnapshot) {
    try {
      var _g = function(id){ return (document.getElementById(id) || {}).value || ''; };
      _aiLetterDraft = _aiLetterCtx ? {
        entityType: _aiLetterCtx.entityType, entityId: _aiLetterCtx.entityId,
        recipient: _g('ai_letter_recipient'), address: _g('ai_letter_address'),
        purpose: _g('ai_letter_purpose'), tone: _g('ai_letter_tone'),
        format: _g('ai_letter_format'),
        details: _g('ai_letter_details'), result: _g('ai_letter_result'),
        t: Date.now()
      } : _aiLetterDraft;
    } catch(e) {}
  }
  m.style.display = 'none';
};

// Resolve a tenant's LIVE rent-ledger arrears for the letter writer, so the
// draft can state the real balance and ask for a payment arrangement -- never a
// fabricated figure. Uses the housing arrears engine (arrears.js, loaded on
// housing.html + tenants.html); returns null when it isn't available or the
// recipient isn't a known tenant (an applicant, a typo), so applicant letters
// and pages without the engine simply omit arrears.
function _aiLetterResolveArrears(name) {
  name = (name || '').trim();
  if (!name) return Promise.resolve(null);
  if (typeof window.arrearsTenantByName !== 'function' || typeof window.arrearsStateForTenant !== 'function') {
    return Promise.resolve(null);
  }
  var fmt = function(n){
    try { return (typeof window.formatCurrency === 'function') ? window.formatCurrency(n) : ('$' + Number(n).toFixed(2)); }
    catch(e){ return '$' + (Number(n) || 0).toFixed(2); }
  };
  var run = function(){
    try {
      var t = window.arrearsTenantByName(name);
      if (!t || !t.id) return null;
      var state = window.arrearsStateForTenant(t.id);
      if (!state) return null;
      var bal = Math.round((Number(state.balance) || 0) * 100) / 100;
      // This nation's rent ledger stores money OWED as a NEGATIVE balance (the
      // same convention the TIC arrears display uses: negative = DR/owed). The
      // letter server treats arrearsAmount > 0 as "owes", so convert the stored
      // balance into an amount-owed figure: owed = -bal (a negative stored
      // balance becomes a positive amount owed; a positive credit becomes
      // negative, i.e. not owed -> good standing).
      var owed = -bal;
      return { balance: owed, formatted: fmt(Math.abs(owed)), hasArrangement: !!state.hasApproved };
    } catch(e){ return null; }
  };
  if (typeof window.arrearsLoad === 'function') {
    return window.arrearsLoad().then(run).catch(function(){ return null; });
  }
  return Promise.resolve(run());
}

window._aiLetterGenerate = function() {
  var recipient = (document.getElementById('ai_letter_recipient') || {}).value || '';
  var address   = (document.getElementById('ai_letter_address')   || {}).value || '';
  var purpose   = (document.getElementById('ai_letter_purpose')   || {}).value || 'General correspondence';
  var tone      = (document.getElementById('ai_letter_tone')      || {}).value || 'professional';
  var details   = (document.getElementById('ai_letter_details')   || {}).value || '';
  if (!recipient.trim() && !details.trim()) {
    if (typeof showToast === 'function') showToast('Add a recipient and/or describe what the letter should say.', {type:'error'});
    return;
  }
  var format  = (document.getElementById('ai_letter_format') || {}).value || 'letter';
  var btn = document.getElementById('ai_letter_gen_btn');
  var st  = document.getElementById('ai_letter_status');
  if (btn) btn.disabled = true;
  if (st) st.textContent = 'Drafting…';
  _aiLetterResolveArrears(recipient).then(function(arr){
    return _aiCall({
    type: 'letter',
    message: (format === 'email') ? 'Write the email.' : 'Write the letter.',
    context: {
      nation:     (window.NATION_CONFIG && (NATION_CONFIG.display_name || NATION_CONFIG.short)) || 'the First Nation',
      format:     format,
      recipient:  recipient.trim() || 'the resident',
      address:    address.trim(),
      purpose:    purpose,
      tone:       tone,
      details:    details.trim(),
      sender:     ((window.NATION_CONFIG && (NATION_CONFIG.display_name || NATION_CONFIG.short)) || '') + ' Housing Department',
      policyText: _aiPolicyText(),
      portalUrl:  (((window.NATION_CONFIG && NATION_CONFIG.portal_base) || (window.location && window.location.origin) || '') + '/portal.html'),
      arrearsAmount:    (arr && arr.balance != null) ? arr.balance : '',
      arrearsFormatted: (arr && arr.formatted) ? arr.formatted : '',
      hasArrangement:   !!(arr && arr.hasArrangement),
      role:       window._effectiveRole || window.currentRole || ''
    },
    history: []
  });
  }).then(function(data){
    if (data.error) throw new Error(data.error);
    var res = document.getElementById('ai_letter_result');
    if (res) res.value = data.reply || '';
    var rw = document.getElementById('ai_letter_result_wrap');
    if (rw) rw.style.display = '';
    if (res) res.focus();
  }).catch(function(err){
    if (typeof showToast === 'function') showToast('Letter draft failed: ' + err.message, {type:'error'});
  }).finally(function(){
    if (btn) btn.disabled = false;
    if (st) st.textContent = '';
  });
};

// Build the letter PDF on the app's OFFICIAL branded letterhead and return a
// Blob. Reuses _makePdfDoc (notifications.js) -- the same letterhead the TIC
// agreements/leases use: nation logo + name + mailing address + contact line,
// a brand-accent rule, and a "Page X of Y" footer -- so an AI-drafted letter
// looks exactly like every other document the office sends.
async function _aiLetterPdfBlob(letterText, purpose) {
  if (typeof window.loadJsPdf === 'function') { await window.loadJsPdf(); }
  else if (typeof _loadJsPdf === 'function') { await _loadJsPdf(); }
  if (typeof _makePdfDoc !== 'function' || !(window.jspdf && window.jspdf.jsPDF)) {
    throw new Error('Branded letterhead is unavailable on this page.');
  }
  var logo = (typeof _fetchLogoForPdf === 'function') ? await _fetchLogoForPdf() : null;
  var nc = window.NATION_CONFIG || {};
  var nation = nc.display_name || nc.short || 'Housing';
  var today = new Date().toLocaleDateString('en-CA', { year: 'numeric', month: 'long', day: 'numeric' });
  var title = (purpose && String(purpose).trim()) ? String(purpose).toUpperCase() : 'LETTER';
  var ctx = _makePdfDoc({
    logoDataUrl:    logo,
    headerTitle:    title,
    headerSubtitle: today,
    footerLeft:     nation + ' Housing Department'
  });
  ctx.gap(4);
  // One paragraph per blank-line-separated block; single newlines inside a
  // block (recipient address, signature) are preserved by splitTextToSize.
  var blocks = String(letterText || '').replace(/\r\n?/g, '\n').split(/\n{2,}/);
  for (var i = 0; i < blocks.length; i++) {
    var b = blocks[i].replace(/^\n+|\n+$/g, '');
    if (b.trim()) { ctx.paragraph(b, 10.5); ctx.gap(2.5); }
  }
  ctx.finish();                 // stamps the footer + page numbers
  return ctx.pdf.output('blob');
}

window._aiLetterSavePdf = function() {
  var res = document.getElementById('ai_letter_result');
  var text = res ? (res.value || '').trim() : '';
  if (!text) { if (typeof showToast === 'function') showToast('Nothing to save yet.', {type:'error'}); return; }
  if (!_aiLetterCtx || typeof _aiLetterCtx.saveFile !== 'function') {
    if (typeof showToast === 'function') showToast('Cannot file the letter here.', {type:'error'}); return;
  }
  var btn = document.getElementById('ai_letter_save_btn');
  if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
  var purpose = ((document.getElementById('ai_letter_purpose') || {}).value || 'Letter')
    .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'Letter';
  var fname = 'Letter-' + purpose + '-' + new Date().toISOString().slice(0, 10) + '.pdf';
  var purposeLabel = (document.getElementById('ai_letter_purpose') || {}).value || '';
  _aiLetterPdfBlob(text, purposeLabel).then(function(blob){
    _aiLetterCtx.saveFile(blob, fname, 'other');
    if (typeof showToast === 'function') showToast('Letter saved to documents.', {type:'info'});
    _aiLetterDraft = null;         // saved -> nothing to recover
    _aiLetterClose(true);          // skip the draft snapshot on a successful save
  }).catch(function(err){
    if (typeof showToast === 'function') showToast('Could not create the PDF: ' + (err && err.message ? err.message : err), {type:'error'});
  }).finally(function(){
    if (btn) { btn.disabled = false; btn.innerHTML = '📄 Save as PDF to documents'; }
  });
};
