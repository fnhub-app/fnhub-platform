/* ============================================================
 * mail-init.js — CLFN Housing Suite
 * Email Intake triage: list forwarded emails, assign to a unit /
 * tenant (files attachments + body to the unit's documents), or dismiss.
 * Rows are created by the `email-intake` Edge Function (Cloudflare Email
 * Routing). Triage-first: nothing is auto-filed.
 * ============================================================ */

'use strict';

window._emailIntake = [];
window._mailQ       = '';
window._mailStatus  = 'new';
window._mailUnitSS  = null;
window._mailActiveId = null;
window._mailStaffByEmail = {};   // lowercased email -> staff display name

function _mailHeaders() {
  return Object.assign({}, window.HOUSING_HEADERS || {}, { 'Content-Type': 'application/json' });
}
function _mailEsc(s) {
  return (typeof escapeHtml === 'function') ? escapeHtml(s == null ? '' : String(s))
    : String(s == null ? '' : s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
function _mailFmtWhen(iso) {
  if (!iso) return '—';
  var d = new Date(iso);
  if (isNaN(d.getTime())) return String(iso).slice(0, 16);
  return d.toLocaleDateString('en-CA') + ' ' + d.toTimeString().slice(0, 5);
}

async function _mailLoadUnits() {
  if (window.housingUnits && window.housingUnits.length) return;
  try {
    var r = await fetch(window.SUPABASE_URL + '/rest/v1/housing_units?select=id,num,street,assigned_name,archived&order=street,num&limit=9999', { headers: _mailHeaders() });
    if (!r.ok) return;
    var data = await r.json();
    window.housingUnits = data.map(function(row){ return { id: row.id, num: row.num, street: row.street, assignedName: row.assigned_name, archived: !!row.archived }; });
  } catch(e) { console.warn('[mail] units load:', e); }
}

// Intake emails are FORWARDED by a registered employee, so the sender address
// is a staff address. Load staff to resolve "Forwarded by <employee>".
async function _mailLoadStaff() {
  try {
    var r = await fetch(window.SUPABASE_URL + '/rest/v1/staff?select=email,name&limit=9999', { headers: _mailHeaders() });
    if (!r.ok) return;
    var data = await r.json();
    var map = {};
    (data || []).forEach(function(s){ if (s && s.email) map[String(s.email).trim().toLowerCase()] = s.name || ''; });
    window._mailStaffByEmail = map;
  } catch(e) { console.warn('[mail] staff load:', e); }
}

// Resolve who forwarded an intake email: the registered employee's name when
// the sender matches a staff address, else the email's own display name/address.
function _mailForwardedBy(row) {
  var em = String((row && row.from_email) || '').trim().toLowerCase();
  var staffName = em && window._mailStaffByEmail ? window._mailStaffByEmail[em] : '';
  return staffName || (row && (row.from_name || row.from_email)) || 'Unknown';
}

// The tenant assigned to a unit (for showing WHO the suggested unit belongs to,
// not just its address). '' when the unit is vacant / not found.
function _mailUnitTenant(unitId) {
  if (!unitId) return '';
  var u = (window.housingUnits || []).filter(function(x){ return String(x.id) === String(unitId); })[0];
  return (u && u.assignedName) ? u.assignedName : '';
}
// Friendly unit label: "<address> — <tenant>" (tenant appended when housed).
function _mailUnitLabel(unitId, addr) {
  var t = _mailUnitTenant(unitId);
  return (addr || unitId || '') + (t ? ' — ' + t : '');
}

async function loadEmailIntake() {
  var tb = document.getElementById('mail_tbody');
  if (tb) tb.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--muted);">Loading…</td></tr>';
  try {
    var r = await fetch(window.SUPABASE_URL + '/rest/v1/email_intake?select=*&order=created_at.desc&limit=500', { headers: _mailHeaders() });
    if (!r.ok) throw new Error(await r.text());
    window._emailIntake = await r.json();
  } catch(e) {
    console.warn('[mail] load error:', e);
    window._emailIntake = [];
  }
  renderEmailIntakeList();
}
window.loadEmailIntake = loadEmailIntake;

function renderEmailIntakeList() {
  var all  = window._emailIntake || [];
  var list = all.slice();
  var q = (window._mailQ || '').toLowerCase();
  if (q) list = list.filter(function(m){ return ((m.from_email||'') + ' ' + (m.from_name||'') + ' ' + (m.subject||'')).toLowerCase().indexOf(q) !== -1; });
  if (window._mailStatus) list = list.filter(function(m){ return (m.status||'new') === window._mailStatus; });

  // KPI strip
  var kpi = document.getElementById('mail_kpi_strip');
  if (kpi) {
    var nNew = all.filter(function(m){ return (m.status||'new')==='new'; }).length;
    var nAsg = all.filter(function(m){ return m.status==='assigned'; }).length;
    var nDis = all.filter(function(m){ return m.status==='dismissed'; }).length;
    function card(label, val) {
      return '<div class="card" style="flex:0 0 150px;box-sizing:border-box;padding:14px 16px;">'
        + '<div style="font-size:24px;font-weight:700;color:var(--text);line-height:1.1;">' + val + '</div>'
        + '<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.05em;margin-top:3px;">' + label + '</div></div>';
    }
    kpi.innerHTML = card('Needs filing', nNew) + card('Filed', nAsg) + card('Dismissed', nDis);
  }

  var tb = document.getElementById('mail_tbody');
  if (!tb) return;
  if (!list.length) {
    tb.innerHTML = '<tr><td colspan="7" style="text-align:center;padding:40px;color:var(--muted);">No emails' + (window._mailStatus ? ' with this status' : '') + '.</td></tr>';
    return;
  }
  tb.innerHTML = list.map(function(m){
    var atts = Array.isArray(m.attachments) ? m.attachments.length : 0;
    var sugg = Array.isArray(m.suggested_match) ? m.suggested_match : [];
    var suggLabel = sugg.length ? _mailEsc(sugg[0].label || '') + (sugg.length > 1 ? ' +' + (sugg.length - 1) : '') : '<span style="color:var(--muted);">—</span>';
    var statusLbl = (m.status === 'assigned') ? 'Filed' : (m.status === 'dismissed') ? 'Dismissed' : 'Needs filing';
    var actionBtn = (m.status === 'new')
      ? '<button class="btn btn-primary" style="padding:5px 12px;font-size:12px;" onclick="openMailTriage(\'' + m.id + '\')">Triage &rarr;</button>'
      : '<button class="btn btn-ghost" style="padding:5px 12px;font-size:12px;" onclick="openMailTriage(\'' + m.id + '\')">View</button>';
    return '<tr style="border-bottom:1px solid var(--border);">'
      + '<td style="padding:10px 12px;">' + _mailEsc(_mailForwardedBy(m)) + '<div style="font-size:11px;color:var(--muted);">' + _mailEsc(m.from_email || '') + '</div></td>'
      + '<td style="padding:10px 12px;max-width:280px;">' + _mailEsc(m.subject || '(no subject)') + '</td>'
      + '<td style="padding:10px 12px;white-space:nowrap;color:var(--muted);">' + _mailFmtWhen(m.created_at) + '</td>'
      + '<td style="padding:10px 12px;text-align:center;">' + (atts || '—') + '</td>'
      + '<td style="padding:10px 12px;">' + suggLabel + '</td>'
      + '<td style="padding:10px 12px;white-space:nowrap;color:var(--muted);">' + statusLbl + '</td>'
      + '<td style="padding:10px 12px;text-align:right;">' + actionBtn + '</td>'
      + '</tr>';
  }).join('');
}
window.renderEmailIntakeList = renderEmailIntakeList;

function closeMailTriage() {
  var m = document.getElementById('mail_modal');
  if (m) { m.style.display = 'none'; m.innerHTML = ''; }
  window._mailActiveId = null;
  window._mailUnitSS = null;
}
window.closeMailTriage = closeMailTriage;

async function openMailTriage(id) {
  var row = (window._emailIntake || []).filter(function(m){ return m.id === id; })[0];
  if (!row) return;
  window._mailActiveId = id;
  var modal = document.getElementById('mail_modal');
  if (!modal) return;

  var atts = Array.isArray(row.attachments) ? row.attachments : [];
  var sugg = Array.isArray(row.suggested_match) ? row.suggested_match : [];
  var isNew = (row.status || 'new') === 'new';

  var suggHtml = sugg.length
    ? sugg.map(function(s){
        // Lead with the tenant name (who the unit belongs to), then the address,
        // then the match reason — so staff recognize the person, not just a street.
        var tenant = _mailUnitTenant(s.unitId) || (s.type === 'tenant' ? (s.label || '') : '');
        var addr = s.label || '';
        var head = tenant ? (tenant + (addr && addr !== tenant ? ' · ' + addr : '')) : addr;
        var label = '<b>' + _mailEsc(head) + '</b>' + (s.reason ? ' <span style="color:var(--muted);">— ' + _mailEsc(s.reason) + '</span>' : '');
        var uid = _mailEsc(s.unitId || '');
        var pickLabel = _mailEsc(_mailUnitLabel(s.unitId, s.label).replace(/\x27/g,"\\x27"));
        return uid
          ? '<button type="button" class="btn btn-ghost" style="font-size:12px;margin:0 6px 6px 0;text-align:left;" onclick="_mailPickSuggestion(\'' + uid + '\',\'' + pickLabel + '\')">' + label + '</button>'
          : '<span style="display:inline-block;font-size:12px;color:var(--muted);margin:0 6px 6px 0;padding:4px 0;">' + label + ' (name only — pick the unit below)</span>';
      }).join('')
    : '<span style="font-size:12px;color:var(--muted);">No automatic match — pick the unit below.</span>';

  var attHtml = atts.length
    ? atts.map(function(a, i){
        var ap = _mailEsc((a.path||'').replace(/\x27/g,"\\x27"));
        var an = _mailEsc((a.name || ('attachment ' + (i+1))).replace(/\x27/g,"\\x27"));
        return '<div style="display:flex;align-items:center;gap:8px;padding:4px 0;font-size:12.5px;">'
          + '<span>📎 ' + _mailEsc(a.name || ('attachment ' + (i+1))) + '</span>'
          + '<button type="button" class="btn btn-ghost" style="padding:2px 8px;font-size:11px;" onclick="_mailOpenAttachment(\'' + ap + '\',\'' + an + '\')">View</button>'
          + '</div>';
      }).join('') + '<div style="font-size:11px;color:var(--muted);margin-top:4px;">⚠ Attachments are from an unverified external sender — scan before opening.</div>'
    : '<div style="font-size:12px;color:var(--muted);">No attachments.</div>';

  var bodyLink = row.body_path
    ? '<button type="button" class="btn btn-ghost" style="padding:2px 8px;font-size:11px;" onclick="_mailViewFile(\'' + _mailEsc(String(row.body_path).replace(/\x27/g,"\\x27")) + '\')">Open full email</button>'
    : '';

  modal.innerHTML =
    '<div class="card" style="max-width:640px;width:100%;max-height:90vh;overflow:auto;padding:0;">'
    + '<div class="modal-hdr" style="display:flex;justify-content:space-between;align-items:center;padding:14px 18px;">'
    +   '<div class="modal-hdr-title">Triage forwarded email</div>'
    +   '<button type="button" class="btn-close-dark-30" onclick="closeMailTriage()">&times;</button>'
    + '</div>'
    + '<div style="padding:16px 18px;display:flex;flex-direction:column;gap:14px;">'
    +   '<div>'
    +     '<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;">Forwarded by</div>'
    +     '<div style="font-size:13px;color:var(--text);">' + _mailEsc(_mailForwardedBy(row)) + (row.from_email ? ' &lt;' + _mailEsc(row.from_email) + '&gt;' : '') + '</div>'
    +     '<div style="font-size:11px;color:var(--muted);margin-top:6px;">Received ' + _mailFmtWhen(row.created_at) + '</div>'
    +   '</div>'
    +   '<div>'
    +     '<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;">Subject</div>'
    +     '<div style="font-size:14px;font-weight:600;color:var(--text);">' + _mailEsc(row.subject || '(no subject)') + '</div>'
    +   '</div>'
    +   '<div>'
    +     '<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;">Preview</div>'
    +     '<div style="font-size:12.5px;color:var(--text);white-space:pre-wrap;max-height:120px;overflow:auto;">' + _mailEsc(row.body_preview || '(no text)') + '</div>'
    +     '<div style="margin-top:6px;">' + bodyLink + '</div>'
    +   '</div>'
    +   '<div>'
    +     '<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px;">Attachments</div>'
    +     attHtml
    +   '</div>'
    + (isNew
      ? ('<div style="border-top:1px solid var(--border);padding-top:14px;">'
        +   '<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:6px;">Possible matches <span style="text-transform:none;letter-spacing:0;">(a guess from the email — verify before filing)</span></div>'
        +   '<div style="margin-bottom:10px;">' + suggHtml + '</div>'
        +   '<div style="font-size:11px;color:var(--muted);text-transform:uppercase;letter-spacing:.04em;margin-bottom:4px;">Search for the unit, tenant, or applicant to file to</div>'
        +   '<div id="mail_unit_wrap"></div>'
        +   '<div style="margin-top:10px;"><label style="font-size:11px;color:var(--muted);">Note (optional)</label>'
        +     '<textarea id="mail_assign_note" rows="2" class="tic-input" style="width:100%;box-sizing:border-box;" placeholder="Why / what this is…"></textarea></div>'
        + '</div>'
        + '<div style="display:flex;justify-content:space-between;gap:8px;border-top:1px solid var(--border);padding-top:14px;">'
        +   '<button type="button" class="btn btn-ghost" onclick="dismissEmailIntake()">Dismiss</button>'
        +   '<div style="display:flex;gap:8px;">'
        +     '<button type="button" class="btn btn-ghost" onclick="closeMailTriage()">Cancel</button>'
        +     '<button type="button" class="btn btn-primary" onclick="assignEmailIntake()">File &rarr;</button>'
        +   '</div>'
        + '</div>')
      : ('<div style="border-top:1px solid var(--border);padding-top:14px;font-size:12.5px;color:var(--muted);">'
        +   (row.status === 'assigned'
              ? ('Filed to ' + _mailEsc(row.matched_tenant_name || row.matched_unit_id || 'a unit') + (row.assigned_by ? ' by ' + _mailEsc(row.assigned_by) : '') + '.')
              : 'This email was dismissed' + (row.assigned_by ? ' by ' + _mailEsc(row.assigned_by) : '') + '.')
        +   (row.assign_notes ? '<div style="margin-top:6px;">Note: ' + _mailEsc(row.assign_notes) + '</div>' : '')
        + '</div>'
        + '<div style="display:flex;justify-content:flex-end;border-top:1px solid var(--border);padding-top:14px;">'
        +   '<button type="button" class="btn btn-ghost" onclick="closeMailTriage()">Close</button>'
        + '</div>'))
    + '</div>'
    + '</div>';

  modal.style.display = 'flex';

  if (isNew) {
    // Targets you can file an email to: a UNIT (by address, or by its tenant's
    // name) OR an APPLICANT (by name) who may not be housed yet. Applicant ids
    // are prefixed 'app:' so assignEmailIntake can route them to the
    // application's document library instead of a unit's. _mailPickIndex maps a
    // picker id back to its target so the kind survives the combobox round-trip.
    window._mailPickIndex = {};
    // Units are searchable by ADDRESS and by their TENANT's name (assignedName),
    // so "find a tenant" works by typing the person's name — their unit is the
    // file target. Label makes the type explicit so staff aren't guessing.
    var unitItems = (window.housingUnits || [])
      .filter(function(u){ return !u.archived; })
      .map(function(u){
        var addr = ((u.num||'') + (u.num&&u.street?' ':'') + (u.street||'')) || u.id;
        window._mailPickIndex[String(u.id)] = { kind:'unit', unitId:String(u.id), name:(u.assignedName||'') };
        return { id: String(u.id), label: addr + (u.assignedName ? ' — ' + u.assignedName : ' — (vacant)') + '  ·  Unit' };
      });
    var appItems = (window.applications || [])
      .filter(function(a){ return a && !a.archived; })
      .map(function(a){
        var nm = (((a.fn||'') + ' ' + (a.ln||'')).trim()) || String(a.id);
        var pid = 'app:' + a.id;
        window._mailPickIndex[pid] = { kind:'application', appId:String(a.id), name:nm };
        return { id: pid, label: nm + '  ·  Applicant' };
      });
    var pickItems = unitItems.concat(appItems).sort(function(a,b){ return a.label.localeCompare(b.label); });
    var wrap = document.getElementById('mail_unit_wrap');
    if (wrap && typeof clfnSearchSelect === 'function') {
      window._mailUnitSS = clfnSearchSelect({
        wrap: wrap, items: pickItems, value: '',
        placeholder: 'Type a unit address, tenant name, or applicant name…',
        onChange: function(id2, label){ window._mailUnitSS._selectedId = id2; window._mailUnitSS._selectedLabel = label; }
      });
      // Deliberately NO auto-select. The server suggestion can match the
      // FORWARDING staff's signature (office address / nation name) instead of
      // the person the email is about, so pre-filling it filed emails to the
      // wrong unit. Staff pick the right target by searching (or by tapping a
      // "possible match" chip above, which only fills the search for review).
    }
  }
}
window.openMailTriage = openMailTriage;

function _mailPickSuggestion(unitId, label) {
  // A server-suggested unit that's ARCHIVED isn't in the picker index (built from
  // active units only), so selecting it dead-ends at "pick a unit or applicant"
  // with no explanation when staff hit File. Say so plainly instead.
  var _idx = window._mailPickIndex || {};
  if (unitId && !_idx[String(unitId)]) {
    if (typeof showToast === 'function') showToast('That suggested unit is archived or unavailable — pick an active unit or applicant below.', { type: 'error' });
    return;
  }
  if (window._mailUnitSS) {
    window._mailUnitSS._selectedId = unitId;
    window._mailUnitSS._selectedLabel = label;
    if (typeof window._mailUnitSS.setValue === 'function') { try { window._mailUnitSS.setValue(unitId); } catch(e) {} }
  }
  if (typeof showToast === 'function') showToast('Unit selected: ' + (label || unitId), { type: 'info' });
}
window._mailPickSuggestion = _mailPickSuggestion;

// Open a stored object (email body or attachment) in a new tab via a 1-hour
// signed URL. The signing fetch is async, and iOS Safari blocks a popup opened
// after an await (the user gesture has lapsed) — so the tab must be opened on
// the click itself. Callers that first await something (e.g. the attachment
// confirm) open the tab synchronously and pass it in as `win`; we only navigate
// it once the URL resolves. Called directly (no `win`), we open it here, still
// inside the click handler.
async function _mailViewFile(path, win) {
  if (!path) { if (win) { try { win.close(); } catch(e) {} } return; }
  var w = win || window.open('', '_blank');
  try {
    var url = (typeof sbGetSignedUrl === 'function') ? await sbGetSignedUrl(path) : '';
    if (url) {
      if (w) { try { w.location = url; } catch(e) { window.open(url, '_blank'); } }
      else window.open(url, '_blank');
    } else {
      if (w) { try { w.close(); } catch(e) {} }
      if (typeof showToast === 'function') showToast('Could not open the file.', { type: 'error' });
    }
  } catch(e) {
    if (w) { try { w.close(); } catch(e2) {} }
    if (typeof showToast === 'function') showToast('Could not open the file.', { type: 'error' });
  }
}
window._mailViewFile = _mailViewFile;

// Attachments come from an EXTERNAL, unauthenticated sender and are unverified.
// Warn before opening one so staff treat it like any untrusted download (scan
// first, don't open if the source isn't trusted). The email BODY is stored as
// plain text so it needs no warning; attachments are the risk surface.
async function _mailOpenAttachment(path, name) {
  if (!path) return;
  // Open the tab NOW, on the click, before any await — iOS Safari blocks a
  // popup opened after the confirm + signed-URL fetch resolve. We navigate it
  // once confirmed, or close it on cancel / failure.
  var win = window.open('', '_blank');
  var msg = 'This file was received by email from an external, unverified sender'
    + (name ? ' (' + name + ')' : '') + '. Only open it if you trust the source, and scan it first. Continue?';
  var okToOpen = true;
  if (typeof showConfirm === 'function') {
    okToOpen = await showConfirm({ title: 'Unverified external file', message: msg, confirmText: 'Open anyway', cancelText: 'Cancel' });
  } else {
    okToOpen = window.confirm(msg);
  }
  if (okToOpen) _mailViewFile(path, win);
  else if (win) { try { win.close(); } catch(e) {} }
}
window._mailOpenAttachment = _mailOpenAttachment;

async function _mailPatchRow(id, patch) {
  var r = await fetch(window.SUPABASE_URL + '/rest/v1/email_intake?id=eq.' + encodeURIComponent(id), {
    method: 'PATCH',
    headers: Object.assign({}, _mailHeaders(), { 'Prefer': 'return=minimal' }),
    body: JSON.stringify(patch)
  });
  if (!r.ok) throw new Error(await r.text());
}

async function assignEmailIntake() {
  var id = window._mailActiveId;
  var row = (window._emailIntake || []).filter(function(m){ return m.id === id; })[0];
  if (!row) return;
  var sel = (window._mailUnitSS && window._mailUnitSS._selectedId) || '';
  var tgt = (window._mailPickIndex || {})[sel];
  if (!sel || !tgt) { if (typeof showToast === 'function') showToast('Pick a unit or applicant to file this email to.', { type: 'info' }); return; }

  // Resolve the filing target: a UNIT's document library (entity 'tenant' + unit
  // id) or an APPLICANT's application library (entity 'application' + app id).
  // Same one-object/many-entities meta pattern either way (no re-upload) — the
  // objects already live in Storage under email-intake/<id>/.
  var entityType, entityId, targetName, matchedUnitId;
  if (tgt.kind === 'application') {
    entityType = 'application';
    entityId = tgt.appId;
    targetName = tgt.name || (window._mailUnitSS && window._mailUnitSS._selectedLabel) || '';
    matchedUnitId = null;
  } else {
    var unit = (window.housingUnits || []).filter(function(u){ return String(u.id) === String(tgt.unitId); })[0] || {};
    entityType = 'tenant';
    entityId = tgt.unitId;
    targetName = unit.assignedName || tgt.name || (window._mailUnitSS && window._mailUnitSS._selectedLabel) || '';
    matchedUnitId = String(tgt.unitId);
  }

  var note = (document.getElementById('mail_assign_note') || {}).value || '';
  var actor = (window.HOUSING_SESSION && window.HOUSING_SESSION.email) || window.currentRole || 'staff';

  // Don't mark the email "assigned" (and drop it from the queue) if the file
  // service isn't loaded — the row would be filed with zero documents reaching
  // the unit. Abort and let staff retry after a reload instead.
  if (typeof sbSaveFileMeta !== 'function') {
    if (typeof showToast === 'function') showToast('File service not loaded — reload the page before filing this email.', { type: 'error' });
    return;
  }

  if (typeof showToast === 'function') showToast('Filing…', { type: 'info' });

  var filed = [];
  try {
    var atts = Array.isArray(row.attachments) ? row.attachments : [];
    for (var i = 0; i < atts.length; i++) {
      var a = atts[i];
      if (!a || !a.path) continue;
      if (typeof sbSaveFileMeta === 'function') {
        await sbSaveFileMeta(entityType, String(entityId), a.path, a.name || ('attachment-' + (i+1)), a.size || 0, a.contentType || 'application/octet-stream');
        filed.push(a.path);
      }
    }
    // File the email body too, so the message itself lands on the file.
    if (row.body_path && typeof sbSaveFileMeta === 'function') {
      var isHtml = /\.html$/i.test(row.body_path);
      var bodyName = 'Email - ' + String(row.subject || 'message').slice(0, 80) + (isHtml ? '.html' : '.txt');
      await sbSaveFileMeta(entityType, String(entityId), row.body_path, bodyName, 0, isHtml ? 'text/html' : 'text/plain');
      filed.push(row.body_path);
    }

    await _mailPatchRow(id, {
      status: 'assigned', matched_unit_id: matchedUnitId, matched_tenant_name: targetName || null,
      filed_paths: filed, assigned_by: actor, assigned_at: new Date().toISOString(), assign_notes: note || null
    });

    if (typeof auditEntry === 'function') {
      auditEntry(String(entityId), 'email_filed',
        'Filed forwarded email "' + (row.subject || '(no subject)') + '" forwarded by ' + _mailForwardedBy(row)
        + ' to ' + (tgt.kind === 'application' ? ('applicant ' + (targetName || entityId)) : ('unit ' + (targetName || entityId)))
        + (filed.length ? ' (' + filed.length + ' file(s))' : '') + (note ? ' — ' + note : ''), actor);
    }

    // Reflect locally + refresh.
    row.status = 'assigned'; row.matched_unit_id = matchedUnitId; row.matched_tenant_name = targetName; row.filed_paths = filed;
    if (typeof showToast === 'function') showToast('Filed to ' + (targetName || entityId) + ' — see ' + (tgt.kind === 'application' ? 'the application' : 'the unit') + '\'s Documents.', { type: 'info' });
    closeMailTriage();
    renderEmailIntakeList();
    // Keep the unit doc library fresh if it's mounted anywhere on this page.
    if (tgt.kind === 'unit' && typeof udpRenderFilePreviews === 'function') { try { udpRenderFilePreviews(String(entityId)); } catch(e) {} }
  } catch(e) {
    console.warn('[mail] assign failed:', e);
    if (typeof showToast === 'function') showToast('Could not file the email: ' + ((e && e.message) || e), { type: 'error' });
  }
}
window.assignEmailIntake = assignEmailIntake;

async function dismissEmailIntake() {
  var id = window._mailActiveId;
  var row = (window._emailIntake || []).filter(function(m){ return m.id === id; })[0];
  if (!row) return;
  var note = (document.getElementById('mail_assign_note') || {}).value || '';
  var actor = (window.HOUSING_SESSION && window.HOUSING_SESSION.email) || window.currentRole || 'staff';
  try {
    await _mailPatchRow(id, { status: 'dismissed', assigned_by: actor, assigned_at: new Date().toISOString(), assign_notes: note || null });
    if (typeof auditEntry === 'function') {
      auditEntry('EMAIL:' + id, 'email_dismissed', 'Dismissed forwarded email "' + (row.subject || '') + '" from ' + (row.from_email || 'unknown') + (note ? ' — ' + note : ''), actor);
    }
    row.status = 'dismissed';
    if (typeof showToast === 'function') showToast('Email dismissed.', { type: 'info' });
    closeMailTriage();
    renderEmailIntakeList();
  } catch(e) {
    console.warn('[mail] dismiss failed:', e);
    if (typeof showToast === 'function') showToast('Could not dismiss: ' + ((e && e.message) || e), { type: 'error' });
  }
}
window.dismissEmailIntake = dismissEmailIntake;

// ── Page init ────────────────────────────────────────────────────────────────
(async function initMailPage() {
  try {
    var token = sessionStorage.getItem('clfn_housing_token');
    if (!token) { window.location.href = 'index.html'; return; }

    var savedRole  = sessionStorage.getItem('clfn_housing_role')          || 'housing_employee_l1';
    var savedName  = sessionStorage.getItem('clfn_housing_name')          || '';
    var savedEmail = sessionStorage.getItem('clfn_housing_email_session') || '';
    if (typeof HOUSING_HEADERS !== 'undefined') HOUSING_HEADERS['Authorization'] = 'Bearer ' + token;
    if (typeof HOUSING_SESSION !== 'undefined') {
      HOUSING_SESSION.accessToken = token; HOUSING_SESSION.role = savedRole;
      HOUSING_SESSION.name = savedName; HOUSING_SESSION.email = savedEmail;
    }
    window.currentRole = savedRole; window._realRole = savedRole;

    if (typeof resolveHousingRole === 'function') { try { await resolveHousingRole(); } catch(e) {} }
    var role = (typeof HOUSING_SESSION !== 'undefined' && HOUSING_SESSION.role) || savedRole;
    window.currentRole = role; window._realRole = role;

    if (typeof initModuleEnablement === 'function') try { initModuleEnablement(); } catch(e) {}
    if (window.CLFN_MODULES && !window.CLFN_MODULES.isEnabled('email_intake')) {
      if (typeof showModuleDisabledNotice === 'function') showModuleDisabledNotice('Email Intake');
      else window.location.href = 'housing.html';
      return;
    }

    if (typeof updateHeaderUser             === 'function') updateHeaderUser(role);
    if (typeof updateRoleSwitcherVisibility === 'function') updateRoleSwitcherVisibility();
    if (typeof renderHeaderNav              === 'function') renderHeaderNav();
    if (typeof applyRoleVisibility          === 'function') applyRoleVisibility(role);
    if (typeof setHeaderNavActive           === 'function') setHeaderNavActive('admin');
    // Reveal the shell immediately (progressive render); the list fills as data loads.
    if (document.body) document.body.style.opacity = '1';

    if (typeof loadHousingData === 'function') { try { await loadHousingData(); } catch(e) {} }
    // Module re-check after settings hydration (direct-URL fail-open guard).
    if (typeof initModuleEnablement === 'function') try { initModuleEnablement(); } catch(e) {}
    if (typeof moduleOn === 'function' && !moduleOn('email_intake')) {
      if (typeof showModuleDisabledNotice === 'function') showModuleDisabledNotice('Email Intake');
      else window.location.href = 'housing.html';
      return;
    }

    var view = document.getElementById('mailView');
    if (view) view.style.display = 'flex';

    // Show the address staff forward to (from nation config).
    try {
      var _addr = (typeof nationIntakeEmail === 'function') ? nationIntakeEmail() : '';
      var _abEl = document.getElementById('mail_intake_addr');
      if (_abEl && _addr) {
        _abEl.innerHTML = '📧 Staff: forward emails to <strong>' + _mailEsc(_addr) + '</strong> to file them to a unit or tenant here.';
        _abEl.style.display = '';
      }
    } catch(e) {}

    // Units (fallback when loadHousingData didn't populate them) and the staff
    // map are independent -- load them together, then fetch+render the intake
    // list (its render resolves "Forwarded by" from the staff map, so it must
    // come after staff). Previously these three ran as serial awaits.
    await Promise.all([_mailLoadUnits(), _mailLoadStaff()]);
    await loadEmailIntake();
  } catch(e) {
    console.error('[mail] init error:', e);
  } finally {
    document.body.style.opacity = '1';
  }
}());
