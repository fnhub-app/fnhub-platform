// @ts-nocheck
/* ============================================================================
 * user-agreement.js — Platform User Agreement for nation staff.
 *
 * A per-user Terms-of-Use / Acceptable-Use + Privacy agreement that each staff
 * member accepts and e-signs. Self-contained, self-injecting modal (mirrors the
 * help-training.js / ai-assistant.js pattern), loaded on housing.html only.
 *
 * - Auto-generated: the nation name, the user's name/role and the date fill in
 *   from NATION_CONFIG + HOUSING_SESSION at render time (nation-neutral; no
 *   hardcoded nation per the project rule).
 * - E-sign ready: draw a signature, OR type your name when drawing isn't
 *   possible.
 * - Prompted BOTH on first sign-in (blocking until accepted) and any time from
 *   Settings -> User Agreement. Re-prompts when the version changes.
 * - Saved in the platform: one row per acceptance in `user_agreements`, plus a
 *   signed PDF filed in Storage (path recorded on the row).
 *
 * Colours are theme tokens in the DOM and numeric RGB in the PDF, so the file
 * carries no colour literals (color guard) and no nation literals.
 * ========================================================================== */
(function () {
  'use strict';

  // Bump VERSION when the wording changes; everyone is re-prompted to re-sign.
  var UA_VERSION   = '1.0';
  var UA_EFFECTIVE = '2026-12-01';

  // Agreement body. {{...}} tokens fill from the nation/user at render time.
  // Keep nation-neutral: the nation name comes from NATION_CONFIG.
  var UA_CLAUSES = [
    ['1. Acceptance', 'By signing in to and using the {{Platform}} platform ("Platform"), you agree to this User Agreement. If you do not agree, do not access the Platform. You must be an individual authorized by {{Nation}} to have an account.'],
    ['2. Your account and access', 'Your account is personal to you. You will keep your credentials confidential; not share your login, password or two-factor device; maintain two-factor authentication where required; and sign out of shared devices. You are responsible for all activity under your account, and will report a suspected compromise to your administrator immediately.'],
    ['3. Authorized use only', 'You will access only the information and features your role permits, and only for the legitimate housing-administration purposes of {{Nation}}. You will not attempt to reach data you are not authorized to see, circumvent permission or approval controls, or use another person’s account.'],
    ['4. Your responsibilities with data', 'Much of the information in the Platform is personal and sensitive — applicants’ and tenants’ names, household details, finances and housing circumstances. You will enter information accurately and in good faith; use personal information only as needed to do your job; not copy, export, screenshot, email or disclose it except as your role and {{Nation}}’s policies allow; and protect anything you do export as you would a paper file.'],
    ['5. Respect for community data sovereignty (OCAP)', 'You acknowledge that the data in the Platform belongs to {{Nation}} and its members, consistent with the principles of Ownership, Control, Access and Possession (OCAP). You will handle it accordingly and will not use it for any purpose outside your authorized duties.'],
    ['6. Acceptable use', 'You will not use the Platform for any unlawful, harassing, discriminatory or fraudulent purpose; upload malware or attempt to breach security; probe, scrape, reverse-engineer or overload the Platform; or use it in a manner that violates {{Nation}}’s policies or applicable law. The AI assistant is a support tool only — you remain responsible for decisions and will not rely on it as legal or professional advice.'],
    ['7. Privacy', '{{Platform}} processes personal information on behalf of {{Nation}} to provide the Platform. Each nation’s data is kept in its own isolated database; it is not sold, shared with third parties except service providers needed to run the service, used for advertising, or used to train artificial-intelligence models. Handling of personal information is governed by applicable privacy law (including PIPEDA and any applicable provincial or First Nations privacy requirements). You will comply with {{Nation}}’s privacy policies and only collect, use and disclose personal information as those policies and the law permit.'],
    ['8. Monitoring and audit', 'For security and accountability, the Platform logs actions taken under your account (sign-ins, record changes, approvals, exports and AI queries). You consent to this logging. The logs may be reviewed by {{Nation}}’s authorized administrators and by {{Platform}} for security, support and audit purposes.'],
    ['9. Confidentiality', 'You will keep confidential all non-public information you access through the Platform, during and after your use of it. This obligation survives the end of your access.'],
    ['10. Intellectual property', 'The Platform, its software and its design are owned by the Provider. You receive a personal, non-transferable, revocable right to use the Platform for {{Nation}}’s purposes while authorized. {{Nation}}’s data remains {{Nation}}’s.'],
    ['11. Availability and changes', 'We work to keep the Platform available and secure but do not guarantee uninterrupted service. We may update features and this Agreement; material changes will be presented for your acceptance. Continued use after an update means you accept the updated Agreement.'],
    ['12. Suspension and termination of access', 'Your access may be suspended or ended by {{Nation}} or by the Provider — for example when you leave your role, breach this Agreement, or where required for security. On termination you will stop using the Platform and will not retain copies of personal information except as {{Nation}}’s records policies require.'],
    ['13. Disclaimer and limitation of liability', 'The Platform is provided "as is." To the fullest extent permitted by law, the Provider is not liable to you, as an individual user, for indirect or consequential damages arising from your use of the Platform. Nothing in this Agreement limits liability that cannot be limited by law.'],
    ['14. Governing law', 'This Agreement is governed by the laws of the Province of Ontario and the federal laws of Canada applicable there, without regard to conflict-of-laws rules.'],
    ['15. Acknowledgement', 'I confirm that I am an authorized user of {{Nation}}, that I have read and understood this Agreement, and that I agree to be bound by it.']
  ];

  function _nationName() { try { return (window.NATION_CONFIG && (NATION_CONFIG.display_name || NATION_CONFIG.short)) || 'the Nation'; } catch (e) { return 'the Nation'; } }
  function _platformName() { try { return (window.NATION_CONFIG && NATION_CONFIG.product_name) || 'Nation Pathways'; } catch (e) { return 'Nation Pathways'; } }
  function _userName() { try { return (window.HOUSING_SESSION && HOUSING_SESSION.name) || (window.HOUSING_SESSION && HOUSING_SESSION.email) || ''; } catch (e) { return ''; } }
  function _userEmail() { try { return (window.HOUSING_SESSION && HOUSING_SESSION.email) || ''; } catch (e) { return ''; } }
  function _userRole() {
    var r = window.currentRole || window._realRole || '';
    try { if (typeof roleLabel === 'function' && r) return roleLabel(r); } catch (e) {}
    return r || 'Staff';
  }
  function _esc(s) { return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function _fill(s) {
    return String(s).replace(/\{\{Nation\}\}/g, _nationName()).replace(/\{\{Platform\}\}/g, _platformName());
  }
  function _today() { var d = new Date(); return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
  // Nation brand logo: the applied theme logo first, then NATION_CONFIG.
  function _logoUrl() {
    try {
      var s = window._appSettings;
      if (s && s.theme && s.theme.logo) return s.theme.logo;
    } catch (e) {}
    try { if (window.NATION_CONFIG && NATION_CONFIG.logo) return NATION_CONFIG.logo; } catch (e) {}
    return '';
  }

  function _injectStyles() {
    if (document.getElementById('ua_styles')) return;
    var s = document.createElement('style'); s.id = 'ua_styles';
    s.textContent = [
      '#ua_modal{position:fixed;inset:0;z-index:12000;background:rgba(var(--ua-ovl,10,20,16),.55);display:none;align-items:center;justify-content:center;padding:16px;font-family:var(--font-body,inherit);}',
      '#ua_modal.ua-open{display:flex;}',
      '.ua-card{background:var(--surface,#fff);color:var(--text,#16211c);width:100%;max-width:720px;max-height:92vh;border-radius:16px;box-shadow:var(--shadow);display:flex;flex-direction:column;overflow:hidden;}',
      '.ua-hd{background:var(--accent,#1d4639);color:var(--on-accent,#fff);padding:14px 18px;display:flex;align-items:center;gap:12px;}',
      '.ua-logo{flex:0 0 auto;width:44px;height:44px;border-radius:11px;background:var(--white,#fff);display:flex;align-items:center;justify-content:center;overflow:hidden;box-shadow:var(--shadow);}',
      '.ua-logo img{max-width:88%;max-height:88%;object-fit:contain;display:block;}',
      '.ua-hd-tx{min-width:0;}',
      '.ua-hd h2{margin:0;font-size:18px;font-weight:800;line-height:1.15;}',
      '.ua-hd p{margin:3px 0 0;font-size:12px;opacity:.85;}',
      '.ua-print{margin-left:auto;flex:0 0 auto;background:rgba(var(--on-accent-rgb,255,255,255),.16);border:1px solid rgba(var(--on-accent-rgb,255,255,255),.38);color:var(--on-accent,#fff);font-family:inherit;font-size:12.5px;font-weight:700;border-radius:9px;padding:7px 12px;cursor:pointer;white-space:nowrap;}',
      '.ua-body{padding:18px 20px;overflow:auto;flex:1;}',
      '.ua-meta{display:flex;flex-wrap:wrap;gap:6px 18px;font-size:12px;color:var(--muted,#5e6b64);border-bottom:1px solid var(--border,#ece4d8);padding-bottom:12px;margin-bottom:14px;}',
      '.ua-meta b{color:var(--text,#16211c);}',
      '.ua-cl{margin:0 0 12px;}',
      '.ua-cl h3{margin:0 0 3px;font-size:13.5px;font-weight:800;color:var(--text,#16211c);}',
      '.ua-cl p{margin:0;font-size:13px;line-height:1.5;color:var(--muted,#3a463f);}',
      '.ua-sign{border-top:1px solid var(--border,#ece4d8);margin-top:8px;padding-top:14px;}',
      '.ua-sign .lbl{font-size:12px;font-weight:700;color:var(--text,#16211c);margin-bottom:8px;}',
      '.ua-modebar{display:inline-flex;border:1px solid var(--border,#ece4d8);border-radius:9px;overflow:hidden;margin-bottom:10px;}',
      '.ua-modebar button{border:0;background:none;font-family:inherit;font-size:12.5px;font-weight:700;padding:7px 14px;cursor:pointer;color:var(--muted,#5e6b64);}',
      '.ua-modebar button.on{background:var(--accent,#1d4639);color:var(--on-accent,#fff);}',
      '.ua-sigpad{width:100%;height:150px;border:1px dashed var(--border,#cdd5cf);border-radius:10px;background:var(--bg,#fbf8f3);touch-action:none;display:block;}',
      '.ua-typed{width:100%;font-size:22px;font-family:Georgia,\'Times New Roman\',serif;font-style:italic;padding:14px 12px;border:1px solid var(--border,#ece4d8);border-radius:10px;background:var(--bg,#fbf8f3);color:var(--text,#16211c);}',
      '.ua-sighint{font-size:11px;color:var(--muted,#5e6b64);margin-top:6px;}',
      '.ua-clear{font-size:12px;font-weight:700;color:var(--accent,#1d4639);background:none;border:0;cursor:pointer;padding:4px 0;}',
      '.ua-msg{font-size:12.5px;min-height:16px;margin:8px 0 0;}',
      '.ua-msg.err{color:var(--danger,#b4332a);}.ua-msg.ok{color:var(--accent,#1d4639);}',
      '.ua-ft{border-top:1px solid var(--border,#ece4d8);padding:12px 20px;display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap;align-items:center;background:var(--surface,#fff);}',
      '.ua-ft .grow{margin-right:auto;font-size:12px;color:var(--muted,#5e6b64);}',
      '.ua-btn{font-family:inherit;font-size:14px;font-weight:700;border-radius:10px;padding:11px 18px;cursor:pointer;border:1px solid var(--border,#ece4d8);background:var(--surface,#fff);color:var(--text,#16211c);}',
      '.ua-btn.primary{background:var(--accent,#1d4639);color:var(--on-accent,#fff);border-color:var(--accent,#1d4639);}',
      '.ua-btn.ghost{background:none;}'
    ].join('');
    document.head.appendChild(s);
  }

  function _agreementBodyHtml() {
    var meta = '<div class="ua-meta">'
      + '<span>Applies to: <b>' + _esc(_nationName()) + '</b></span>'
      + '<span>User: <b>' + _esc(_userName()) + '</b></span>'
      + '<span>Role: <b>' + _esc(_userRole()) + '</b></span>'
      + '<span>Version <b>' + _esc(UA_VERSION) + '</b></span>'
      + '<span>Effective <b>' + _esc(UA_EFFECTIVE) + '</b></span>'
      + '</div>';
    var body = UA_CLAUSES.map(function (c) {
      return '<div class="ua-cl"><h3>' + _esc(_fill(c[0])) + '</h3><p>' + _esc(_fill(c[1])) + '</p></div>';
    }).join('');
    return meta + body;
  }

  // ---- data access -----------------------------------------------------------
  function _headers() { return (typeof HOUSING_HEADERS !== 'undefined') ? HOUSING_HEADERS : {}; }
  function _restBase() { return (typeof SUPABASE_URL !== 'undefined') ? (SUPABASE_URL + '/rest/v1') : ''; }

  // true = signed current version; false = not signed; null = couldn't tell.
  function _hasSigned() {
    var email = _userEmail(); if (!email || !_restBase()) return Promise.resolve(null);
    var url = _restBase() + '/user_agreements?select=id&user_email=eq.' + encodeURIComponent(email)
      + '&version=eq.' + encodeURIComponent(UA_VERSION) + '&limit=1';
    return fetch(url, { headers: _headers() }).then(function (r) {
      if (!r.ok) return null;
      return r.json().then(function (rows) { return Array.isArray(rows) && rows.length > 0; });
    }).catch(function () { return null; });
  }

  // ---- first-login prompt (blocking) ----------------------------------------
  var _promptedThisLoad = false;
  window._uaMaybePrompt = function () {
    if (_promptedThisLoad) return;
    if (!_userEmail()) return;
    _promptedThisLoad = true;
    _hasSigned().then(function (signed) {
      // Fail-open: only block when we definitively know it's unsigned.
      if (signed === false) openUserAgreement({ required: true });
    });
  };

  // ---- the modal -------------------------------------------------------------
  var _sigMode = 'draw';
  function _setSigMode(mode) {
    _sigMode = mode;
    var dp = document.getElementById('ua_draw_panel');
    var tp = document.getElementById('ua_type_panel');
    if (dp) dp.style.display = (mode === 'draw') ? '' : 'none';
    if (tp) tp.style.display = (mode === 'type') ? '' : 'none';
    var bd = document.getElementById('ua_mode_draw');
    var bt = document.getElementById('ua_mode_type');
    if (bd) bd.classList.toggle('on', mode === 'draw');
    if (bt) bt.classList.toggle('on', mode === 'type');
    if (mode === 'draw' && typeof _initSigPad === 'function') { try { _initSigPad('ua_sig_pad'); } catch (e) {} }
  }
  window._uaSetSigMode = _setSigMode;

  window._uaClearSig = function () {
    var c = document.getElementById('ua_sig_pad');
    if (c) { try { c.getContext('2d').clearRect(0, 0, c.width, c.height); c.classList.remove('has-sig'); } catch (e) {} }
  };

  function _closeModal() {
    var m = document.getElementById('ua_modal');
    if (m) { m.classList.remove('ua-open'); m.innerHTML = ''; }
  }
  window.closeUserAgreement = _closeModal;

  function openUserAgreement(opts) {
    opts = opts || {};
    _injectStyles();
    var m = document.getElementById('ua_modal');
    if (!m) { m = document.createElement('div'); m.id = 'ua_modal'; document.body.appendChild(m); }
    var required = !!opts.required;
    var footRight = required
      ? '<button class="ua-btn ghost" type="button" data-ua="signout">Decline &amp; sign out</button><button class="ua-btn primary" type="button" data-ua="sign">Agree &amp; sign</button>'
      : '<button class="ua-btn ghost" type="button" data-ua="close">Close</button><button class="ua-btn primary" type="button" data-ua="sign">Agree &amp; sign</button>';
    m.innerHTML =
      '<div class="ua-card" role="dialog" aria-modal="true" aria-label="Platform User Agreement">'
      + '<div class="ua-hd">'
      +   (_logoUrl() ? '<div class="ua-logo"><img src="' + _esc(_logoUrl()) + '" alt=""></div>' : '')
      +   '<div class="ua-hd-tx"><h2>Platform User Agreement</h2><p>' + (required ? 'Please review and sign to continue.' : 'Review and re-sign your acceptance.') + '</p></div>'
      +   '<button class="ua-print" type="button" data-ua="print">&#128424; Print</button>'
      + '</div>'
      + '<div class="ua-body">'
      +   _agreementBodyHtml()
      +   '<div class="ua-sign">'
      +     '<div class="lbl">Your signature</div>'
      +     '<div class="ua-modebar"><button type="button" id="ua_mode_draw" class="on" data-ua="mode-draw">✍ Draw</button><button type="button" id="ua_mode_type" data-ua="mode-type">⌨ Type name</button></div>'
      +     '<div id="ua_draw_panel"><canvas id="ua_sig_pad" class="ua-sigpad" width="640" height="150"></canvas>'
      +       '<div style="display:flex;justify-content:space-between;align-items:center;"><span class="ua-sighint">Sign above with your finger or mouse.</span><button type="button" class="ua-clear" data-ua="clear">Clear</button></div></div>'
      +     '<div id="ua_type_panel" style="display:none;"><input id="ua_sig_typed" class="ua-typed" type="text" placeholder="Type your full name" autocomplete="name"/>'
      +       '<div class="ua-sighint">Typing your name here counts as your electronic signature.</div></div>'
      +     '<div class="ua-msg" id="ua_msg"></div>'
      +   '</div>'
      + '</div>'
      + '<div class="ua-ft"><span class="grow">' + _esc(_userName()) + ' · ' + _esc(_today()) + '</span>' + footRight + '</div>'
      + '</div>';
    m.classList.add('ua-open');
    // Wire (CSP-safe: listeners, no inline handlers).
    m.querySelectorAll('[data-ua]').forEach(function (el) {
      el.addEventListener('click', function () {
        var a = el.getAttribute('data-ua');
        if (a === 'mode-draw') _setSigMode('draw');
        else if (a === 'mode-type') _setSigMode('type');
        else if (a === 'clear') window._uaClearSig();
        else if (a === 'close') _closeModal();
        else if (a === 'signout') { if (typeof doLogout === 'function') doLogout(); else { try { sessionStorage.clear(); } catch (e) {} location.href = 'index.html'; } }
        else if (a === 'print') window._uaPrint();
        else if (a === 'sign') _sign(required);
      });
    });
    _setSigMode('draw');
  }
  window.openUserAgreement = openUserAgreement;

  function _msg(t, k) { var el = document.getElementById('ua_msg'); if (el) { el.className = 'ua-msg ' + (k || 'err'); el.textContent = t; } }

  function _collectSignature() {
    if (_sigMode === 'type') {
      var v = (document.getElementById('ua_sig_typed') || {}).value || '';
      v = v.trim();
      return v ? { type: 'type', data: v } : null;
    }
    var c = document.getElementById('ua_sig_pad');
    if (c && c.classList.contains('has-sig')) {
      try { return { type: 'draw', data: (typeof window.sigExportPng === 'function') ? window.sigExportPng(c) : c.toDataURL('image/png') }; } catch (e) { return null; }
    }
    return null;
  }

  function _sign(required) {
    var sig = _collectSignature();
    if (!sig) { _msg(_sigMode === 'type' ? 'Type your full name to sign.' : 'Please draw your signature, or switch to "Type name".'); return; }
    var btn = document.querySelector('#ua_modal [data-ua="sign"]');
    if (btn) { btn.disabled = true; btn.textContent = 'Saving…'; }
    var row = {
      user_email: _userEmail(), user_name: _userName(), role: _userRole(),
      version: UA_VERSION, signature_type: sig.type, signature_data: sig.data,
      signed_at: new Date().toISOString()
    };
    fetch(_restBase() + '/user_agreements', {
      method: 'POST',
      headers: Object.assign({}, _headers(), { 'Content-Type': 'application/json', 'Prefer': 'return=representation' }),
      body: JSON.stringify(row)
    }).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(t || ('HTTP ' + r.status)); });
      return r.json();
    }).then(function (saved) {
      // Acceptance is recorded; close/unblock now. PDF is best-effort after.
      _closeModal();
      if (typeof showToast === 'function') showToast('Agreement signed and recorded.', { type: 'info' });
      var savedRow = Array.isArray(saved) ? saved[0] : saved;
      _filePdf(row, sig, savedRow && savedRow.id);
    }).catch(function (e) {
      console.warn('[ua] sign save failed:', e);
      _msg('Could not save your signature. Please try again' + (/user_agreements/.test(String(e && e.message)) ? ' (is the user_agreements migration run?)' : '') + '.');
      if (btn) { btn.disabled = false; btn.textContent = 'Agree & sign'; }
    });
  }

  // Print / save a copy (for employees). Uses the current signature if one has
  // been drawn/typed; otherwise prints an unsigned copy with a blank line.
  window._uaPrint = function () {
    if (typeof window.loadJsPdf !== 'function') { if (typeof showToast === 'function') showToast('Could not load the print tool.', { type: 'error' }); return; }
    var sig = _collectSignature();
    // Open the tab NOW, inside the click (iPad Safari blocks one opened after
    // jsPDF loads), then send it to the PDF. The old 'dataurlnewwindow' put
    // the PDF in an iframe (iPad shows only page 1) and failed silently when
    // blocked. If no tab could open, download the PDF instead (audit P4).
    var tab = (typeof window.openPendingTab === 'function') ? window.openPendingTab() : null;
    window.loadJsPdf().then(function () {
      var doc;
      try { doc = _buildPdf(sig); }
      catch (e) { console.warn('[ua] print failed:', e); if (tab) tab.fail(); if (typeof showToast === 'function') showToast('Could not create the PDF.', { type: 'error' }); return; }
      if (tab && tab.ok) { try { tab.go(String(doc.output('bloburl'))); return; } catch (e) { tab.fail(); } }
      try { doc.save('user-agreement.pdf'); } catch (e2) {}
    }, function () {
      if (tab) tab.fail();
      if (typeof showToast === 'function') showToast('Could not load the print tool.', { type: 'error' });
    });
  };

  // ---- signed PDF, filed in the platform (best-effort) -----------------------
  function _filePdf(row, sig, rowId) {
    if (typeof window.loadJsPdf !== 'function') return;
    window.loadJsPdf().then(function () {
      try {
        var doc = _buildPdf(sig);
        var blob = doc.output('blob');
        var email = row.user_email.replace(/[^a-z0-9]+/gi, '_').toLowerCase();
        var path = 'agreements/' + email + '/user-agreement-v' + UA_VERSION + '-' + Date.now() + '.pdf';
        if (typeof sbUploadFile !== 'function') return;
        sbUploadFile(path, new File([blob], 'user-agreement.pdf', { type: 'application/pdf' })).then(function (ok) {
          if (!ok) return;
          if (typeof sbSaveFileMeta === 'function') {
            try { sbSaveFileMeta('staff', row.user_email, path, 'Signed User Agreement v' + UA_VERSION, blob.size, 'application/pdf'); } catch (e) {}
          }
          // Record the pdf path on the acceptance row.
          if (rowId && _restBase()) {
            fetch(_restBase() + '/user_agreements?id=eq.' + encodeURIComponent(rowId), {
              method: 'PATCH',
              headers: Object.assign({}, _headers(), { 'Content-Type': 'application/json', 'Prefer': 'return=minimal' }),
              body: JSON.stringify({ pdf_path: path })
            }).catch(function () {});
          }
        });
      } catch (e) { console.warn('[ua] pdf build failed:', e); }
    }, function () {});
  }

  function _buildPdf(sig) {
    var J = window.jspdf && window.jspdf.jsPDF ? window.jspdf.jsPDF : window.jsPDF;
    var doc = new J({ unit: 'pt', format: 'letter' });
    var W = doc.internal.pageSize.getWidth();
    var M = 54, y = 60;
    function ink(r, g, b) { doc.setTextColor(r, g, b); }
    // Nation logo top-right (best-effort; jsPDF handles PNG/JPEG, not SVG).
    var logo = _logoUrl();
    if (logo && /^data:image\/(png|jpe?g)/i.test(logo)) {
      try { doc.addImage(logo, 'PNG', W - M - 46, y - 14, 46, 46); } catch (e) {}
    }
    doc.setFont('helvetica', 'bold'); doc.setFontSize(16); ink(20, 49, 42);
    doc.text('Platform User Agreement', M, y); y += 20;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); ink(110, 110, 110);
    doc.text(_platformName() + '  |  ' + _nationName() + '  |  Version ' + UA_VERSION + '  |  Effective ' + UA_EFFECTIVE, M, y); y += 8;
    doc.setDrawColor(224, 137, 43); doc.setLineWidth(2); doc.line(M, y, M + 90, y); y += 18;

    for (var i = 0; i < UA_CLAUSES.length; i++) {
      var h = _fill(UA_CLAUSES[i][0]); var p = _fill(UA_CLAUSES[i][1]);
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); ink(22, 33, 28);
      var hl = doc.splitTextToSize(h, W - 2 * M);
      var bl = (function () { doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); return doc.splitTextToSize(p, W - 2 * M); })();
      var blockH = hl.length * 13 + bl.length * 12 + 10;
      if (y + blockH > doc.internal.pageSize.getHeight() - 90) { doc.addPage(); y = 60; }
      doc.setFont('helvetica', 'bold'); doc.setFontSize(10.5); ink(22, 33, 28);
      doc.text(hl, M, y); y += hl.length * 13 + 1;
      doc.setFont('helvetica', 'normal'); doc.setFontSize(9.5); ink(70, 80, 73);
      doc.text(bl, M, y); y += bl.length * 12 + 9;
    }

    // Signature block.
    if (y > doc.internal.pageSize.getHeight() - 150) { doc.addPage(); y = 60; }
    y += 6; doc.setDrawColor(236, 228, 216); doc.setLineWidth(1); doc.line(M, y, W - M, y); y += 20;
    doc.setFont('helvetica', 'bold'); doc.setFontSize(10); ink(22, 33, 28);
    doc.text(sig ? 'Signed and accepted' : 'Signature', M, y); y += 16;
    if (sig && sig.type === 'draw') {
      try { window.pdfAddSig(doc, sig.data, M, y, 180, 50); } catch (e) {}
      y += 54;
    } else if (sig) {
      doc.setFont('times', 'italic'); doc.setFontSize(20); ink(20, 49, 42);
      doc.text(String(sig.data), M, y + 18); y += 40;
      doc.setFont('helvetica', 'normal');
    } else {
      y += 40;  // blank space for a handwritten signature on an unsigned copy
    }
    doc.setDrawColor(150, 150, 150); doc.setLineWidth(0.6); doc.line(M, y, M + 200, y); y += 12;
    doc.setFont('helvetica', 'normal'); doc.setFontSize(9); ink(90, 90, 90);
    doc.text('Name: ' + _userName(), M, y); y += 12;
    doc.text('Role: ' + _userRole(), M, y); y += 12;
    doc.text('Nation: ' + _nationName(), M, y); y += 12;
    doc.text('Date: ' + _today() + (sig ? ('   (' + (sig.type === 'draw' ? 'drawn signature' : 'typed electronic signature') + ')') : '   (unsigned copy)'), M, y);

    var pc = doc.internal.getNumberOfPages();
    for (var pg = 1; pg <= pc; pg++) { doc.setPage(pg); doc.setFontSize(8); ink(140, 140, 140); doc.text('Page ' + pg + ' of ' + pc, W - M, doc.internal.pageSize.getHeight() - 24, { align: 'right' }); }
    return doc;
  }

  // ---- first-login boot: wait for session+role, then prompt once -------------
  function _bootPoll() {
    var tries = 0;
    var t = setInterval(function () {
      tries++;
      var ready = _userEmail() && (window.currentRole || window._realRole);
      if (ready) { clearInterval(t); try { window._uaMaybePrompt(); } catch (e) {} }
      else if (tries > 40) { clearInterval(t); }   // ~20s, then give up (fail-open)
    }, 500);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', _bootPoll);
  else _bootPoll();
})();
