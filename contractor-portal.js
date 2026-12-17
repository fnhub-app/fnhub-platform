// ============================================================================
// contractor-portal.js — Contractor Portal B1 proof surface.
//
// Minimal, self-contained. SMS one-time-code login via Supabase phone auth
// (Twilio Verify), then a read-only "My Work Orders" list from the RLS-scoped
// contractor_work_orders projection. Loads only the shared CONFIG layer
// (SUPABASE_URL/ANON + nation branding) — never the staff bundle.
//
// The data boundary is enforced by Postgres RLS, not by this file: a contractor
// only ever receives their own rows regardless of what this code requests.
// ============================================================================
(function () {
  'use strict';

  function el(id) { return document.getElementById(id); }
  function show(id) { var e = el(id); if (e) e.classList.remove('hidden'); }
  function hide(id) { var e = el(id); if (e) e.classList.add('hidden'); }
  function setMsg(m, isErr) {
    var e = el('cp_msg'); if (!e) return;
    e.textContent = m || '';
    e.className = isErr ? 'cp-msg cp-err' : 'cp-msg';
  }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
      return ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c];
    });
  }

  // Local E.164 normalizer (the portal does not load shared-data.js). NA-first:
  // 10 digits -> +1…, 11 starting with 1 -> +…, else digits-only with a '+'.
  function e164(raw) {
    var s = String(raw == null ? '' : raw).trim();
    if (/^\+[1-9]\d{7,14}$/.test(s)) return s;
    var d = s.replace(/[^\d]/g, '');
    if (d.length === 10) return '+1' + d;
    if (d.length === 11 && d.charAt(0) === '1') return '+' + d;
    if (d.length >= 8 && d.length <= 15) return '+' + d;
    return '';
  }

  var SB = window.SUPABASE_URL;
  var ANON = window.SUPABASE_ANON;
  var session = null;
  // Adapter for the shared support widget (support-widget.js) so a signed-in
  // contractor can report an issue. The widget reads phone from the JWT.
  try { window.__supportHost = { source: 'contractor', getToken: function () { return (session && session.access_token) || ''; } }; } catch (e) {}
  var _resendTimer = null;
  var workOrders = [];   // last-loaded rows, indexed by the detail view
  var currentWO = null;  // the work order whose detail is open (for downloads)
  var _compliance = null; // {wsib:{expiry,state}, insurance:{expiry,state}} from contractor-claim
  var _me = null;         // {isOwner, canSeeInvoices, ownerSet} — this login's invoice visibility
  var _team = null;       // [{name,key,isOwner,canSeeInvoices}] — only when this login is the owner
  var _removeArmedKey = null; // which teammate's Remove is armed (two-tap confirm)

  // ── Session persistence (rolling 7 days) ──────────────────────────────────
  // The contractor stays signed in for up to 7 days of inactivity: the Supabase
  // session (access + refresh token) is stashed in localStorage and rehydrated
  // on load, refreshing the short-lived access token when it has expired. Each
  // successful use re-stamps savedAt, so the window rolls forward. Sign-out
  // clears it. All reads/writes are try/caught so a private window (no storage)
  // simply falls back to in-memory, sign-in-each-time behaviour. (Was 24h; widened
  // to 7 days for contractors to cut repeated SMS sign-in codes.)
  var _PERSIST_KEY = 'cp_session_v1';
  var _MAX_AGE_MS  = 7 * 24 * 60 * 60 * 1000;
  function _persistSession() {
    try {
      if (!session || !session.access_token) return;
      localStorage.setItem(_PERSIST_KEY, JSON.stringify({
        access_token:  session.access_token,
        refresh_token: session.refresh_token || '',
        expires_at:    session.expires_at || 0,   // unix seconds
        savedAt:       Date.now()
      }));
    } catch (e) { /* storage unavailable: session stays in-memory only */ }
  }
  function _clearPersisted() { try { localStorage.removeItem(_PERSIST_KEY); } catch (e) { /* ignore */ } }
  function _loadPersisted() {
    try {
      var raw = localStorage.getItem(_PERSIST_KEY);
      if (!raw) return null;
      var rec = JSON.parse(raw);
      if (!rec || !rec.access_token) return null;
      if (!rec.savedAt || (Date.now() - rec.savedAt) > _MAX_AGE_MS) { _clearPersisted(); return null; }
      return rec;
    } catch (e) { return null; }
  }
  // Exchange a refresh token for a fresh session (access tokens expire ~1h).
  async function _refreshSession(refreshToken) {
    var r = await fetch(SB + '/auth/v1/token?grant_type=refresh_token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON },
      body: JSON.stringify({ refresh_token: refreshToken })
    });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok || !d.access_token) throw new Error(d.msg || d.error_description || d.error || ('HTTP ' + r.status));
    return d;
  }

  // Active sign-in channel: 'phone' (SMS code) or 'email' (email code).
  var _authChannel = 'phone';
  function _authTarget() {
    return _authChannel === 'email'
      ? ((el('cp_email') || {}).value || '').trim().toLowerCase()
      : e164((el('cp_phone') || {}).value);
  }
  // POST the OTP request for the active channel. Shared by "Text/Email me a
  // code" and "Resend code". Returns true on success. For email, create_user:true
  // mints the auth user on first sign-in (like phone OTP does for a new number).
  async function sendOtp(target) {
    var payload = (_authChannel === 'email')
      ? { email: target, create_user: true }
      : { phone: target };
    var r = await fetch(SB + '/auth/v1/otp', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON },
      body: JSON.stringify(payload)
    });
    if (!r.ok) {
      var d = await r.json().catch(function () { return {}; });
      throw new Error(d.msg || d.error_description || d.error || ('HTTP ' + r.status));
    }
    return true;
  }
  // Toggle between the phone and email sign-in inputs.
  function showEmailLogin() { _authChannel = 'email'; hide('cp_step_phone'); show('cp_step_email'); setMsg(''); var i = el('cp_email'); if (i) i.focus(); }
  function showPhoneLogin() { _authChannel = 'phone'; hide('cp_step_email'); show('cp_step_phone'); setMsg(''); var i = el('cp_phone'); if (i) i.focus(); }
  // Enter the shared code step, labelled for the channel that just sent.
  function enterCodeStep(target) {
    var v = el('cp_sent_verb'); if (v) v.textContent = (_authChannel === 'email') ? 'emailed' : 'texted';
    var t = el('cp_phone_sent'); if (t) t.textContent = target;
    hide('cp_step_phone'); hide('cp_step_email'); show('cp_step_code'); setMsg('');
  }

  // Disable the Resend button for a cooldown so repeated taps can't trip the
  // provider's SMS rate limit; count down in the button label.
  function startResendCooldown(secs) {
    var btn = el('cp_resend'); if (!btn) return;
    var n = secs;
    if (_resendTimer) { clearInterval(_resendTimer); _resendTimer = null; }
    function tick() {
      if (n <= 0) {
        btn.disabled = false; btn.textContent = 'Resend code';
        if (_resendTimer) { clearInterval(_resendTimer); _resendTimer = null; }
        return;
      }
      btn.disabled = true; btn.textContent = 'Resend code (' + n + 's)';
      n--;
    }
    tick();
    _resendTimer = setInterval(tick, 1000);
  }

  async function requestCode() {
    _authChannel = 'phone';
    var phone = e164(el('cp_phone').value);
    if (!phone) { setMsg('Enter a valid mobile number.', true); return; }
    setMsg('Sending code…');
    try {
      await sendOtp(phone);
      enterCodeStep(phone);
      startResendCooldown(60);
    } catch (err) { setMsg('Could not send a code: ' + err.message, true); }
  }

  async function requestEmailCode() {
    _authChannel = 'email';
    var email = ((el('cp_email') || {}).value || '').trim().toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { setMsg('Enter a valid email address.', true); return; }
    setMsg('Sending code…');
    try {
      await sendOtp(email);
      enterCodeStep(email);
      startResendCooldown(60);
    } catch (err) { setMsg('Could not send a code: ' + err.message, true); }
  }

  // Resend to the same target (phone or email) without leaving the code step.
  async function resendCode() {
    var target = _authTarget();
    if (!target) { setMsg('Enter your ' + (_authChannel === 'email' ? 'email' : 'number') + ' again.', true); return; }
    setMsg('Sending a new code…');
    try {
      await sendOtp(target);
      var codeEl = el('cp_code'); if (codeEl) { codeEl.value = ''; codeEl.focus(); }
      setMsg('A new code was sent to ' + target + '.');
      startResendCooldown(60);
    } catch (err) { setMsg('Could not resend: ' + err.message, true); }
  }

  async function verifyCode() {
    var target = _authTarget();
    var token = (el('cp_code').value || '').trim();
    if (!token) { setMsg('Enter the code we sent you.', true); return; }
    setMsg('Verifying…');
    try {
      var verifyBody = (_authChannel === 'email')
        ? { email: target, token: token, type: 'email' }
        : { phone: target, token: token, type: 'sms' };
      var r = await fetch(SB + '/auth/v1/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON },
        body: JSON.stringify(verifyBody)
      });
      var d = await r.json();
      if (!r.ok || !d.access_token) {
        throw new Error(d.msg || d.error_description || d.error || ('HTTP ' + r.status));
      }
      session = d;
      _persistSession();
      await claimAndLoad();
    } catch (err) { setMsg('Verification failed: ' + err.message, true); }
  }

  async function claimAndLoad() {
    setMsg('Signing you in…');
    // Link this login to a contractor (invite/claim). The Edge Function creates
    // the mapping only when an invite matches AND the phone is on the
    // contractor's record; otherwise there is simply no access (empty).
    try {
      var cr = await fetch(SB + '/functions/v1/contractor-claim', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'apikey': ANON,
          'Authorization': 'Bearer ' + session.access_token
        },
        body: '{}'
      });
      var cd = await cr.json().catch(function () { return {}; });
      if (!cr.ok || !cd.linked) { showNotLinked(cd && cd.reason); return; }
      _compliance = (cd && cd.compliance) || null;
      // Invoice visibility: me (this login) + team (only when this login is the
      // owner). Absent on an older/unredeployed function -> _me stays null and
      // _canSeeInv() fails open (invoices shown), i.e. unchanged behavior.
      _me   = (cd && cd.me)   || null;
      _team = (cd && Array.isArray(cd.team)) ? cd.team : null;
    } catch (e) { showNotLinked('error'); return; }
    await loadWorkOrders();
  }

  // Show the "not set up yet" card with a message tailored to WHY the claim did
  // not link, so a contractor (and staff testing) know the actual next step
  // instead of a generic "contact the office".
  function showNotLinked(reason) {
    var msgEl = el('cp_notlinked_msg');
    if (msgEl) {
      var m;
      switch (reason) {
        case 'no_invite':
          m = "We don't have a portal invite for this number or email yet. Ask the housing office to send you a portal invite, then sign in again.";
          break;
        case 'contact_not_on_contractor':
        case 'phone_not_on_contractor':
          m = "This number or email isn't listed as a contact on your contractor record. Ask the housing office to add it, then sign in again.";
          break;
        case 'deactivated':
          m = 'Your portal access has been turned off. Please contact the housing office.';
          break;
        case 'contractor_not_found':
          m = 'Your portal invite points to a contractor record that no longer exists. Please contact the housing office.';
          break;
        default:
          m = "This number isn't linked to a contractor in the system. Please contact the housing office to be invited to the portal.";
      }
      msgEl.textContent = m;
    }
    hide('cp_login'); show('cp_notlinked');
  }

  async function loadWorkOrders() {
    try {
      var r = await fetch(SB + '/rest/v1/contractor_work_orders?select=*&order=updated_at.desc', {
        headers: { 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token }
      });
      var rows = await r.json();
      renderWorkOrders(Array.isArray(rows) ? rows : []);
      hide('cp_login'); show('cp_app');
      renderCompliance();
      loadPeopleRequests();
      renderTeam();
      // Phone / tablet: suggest adding the portal to the Home Screen.
      if (typeof window.maybeShowInstallHint === 'function') window.maybeShowInstallHint({ app: 'contractor' });
    } catch (e) { setMsg('Could not load your work orders: ' + e.message, true); }
  }

  // Manual refresh (header button) — re-fetch the contractor_work_orders
  // projection so a newly assigned Maintenance Request, an updated note from the
  // housing office, or a status change shows without signing out and back in.
  function refreshWorkOrders(btn) {
    if (btn) { btn.disabled = true; btn.innerHTML = '&#8635; Refreshing&hellip;'; }
    var restore = function () { if (btn) { btn.disabled = false; btn.innerHTML = '&#8635; Refresh'; } };
    Promise.resolve().then(loadWorkOrders).then(restore, restore);
  }

  // Account-level compliance card (WSIB / liability insurance). Renders into
  // #cp_compliance ONLY when a certificate is missing or past its expiry date
  // (per the summary contractor-claim returns); hidden entirely when both are
  // valid. Upload goes to contractor-upload with NO work order (account-level).
  function renderCompliance() {
    var mount = el('cp_compliance');
    if (!mount) return;
    var c = _compliance;
    function needs(x) { return x && (x.state === 'missing' || x.state === 'expired'); }
    var items = [];
    if (c && needs(c.wsib))      items.push({ kind: 'wsib',      label: 'WSIB clearance',     st: c.wsib });
    if (c && needs(c.insurance)) items.push({ kind: 'insurance', label: 'Liability insurance', st: c.insurance });
    if (!items.length) { mount.innerHTML = ''; return; }
    var rows = items.map(function (it) {
      var stateTxt = (it.st.state === 'expired')
        ? ('Expired' + (it.st.expiry ? ' ' + it.st.expiry : ''))
        : 'Not on file';
      return '<div class="cp-comp-item"><div>'
           + '<div class="cp-comp-label">' + esc(it.label) + '</div>'
           + '<div class="cp-comp-state ' + esc(it.st.state) + '">' + esc(stateTxt) + '</div></div>'
           + '<button type="button" class="cp-comp-btn" data-cp-cupload="' + esc(it.kind) + '">Upload</button>'
           + '</div>';
    }).join('');
    mount.innerHTML =
      '<div class="cp-compliance">'
      + '<h3>&#9888; Compliance documents needed</h3>'
      + '<p class="cp-comp-lead">The housing office needs a current copy of the following. Upload a photo or PDF and they will review it and update your file.</p>'
      + rows
      + '<input type="file" id="cp_up_c_wsib" accept="image/*,application/pdf" class="hidden"/>'
      + '<input type="file" id="cp_up_c_insurance" accept="image/*,application/pdf" class="hidden"/>'
      + '<div class="cp-msg" id="cp_comp_msg"></div>'
      + '</div>';
  }

  function compMsg(m, isErr) {
    var e = el('cp_comp_msg'); if (!e) return;
    e.textContent = m || ''; e.className = isErr ? 'cp-msg cp-err' : 'cp-msg';
  }

  // Upload an account-level WSIB / insurance certificate (no work order). One
  // file per tap; posts to contractor-upload WITHOUT unitId/projectNumber.
  function uploadComplianceFiles(kind, files) {
    if (!files || !files.length || !session || !session.access_token) return;
    var f = files[0];
    compMsg('Uploading...');
    var rd = new FileReader();
    rd.onload = function () {
      var b64 = String(rd.result || '').split(',').pop();
      fetch(SB + '/functions/v1/contractor-upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
        body: JSON.stringify({ kind: kind, filename: f.name, contentType: _fileType(f) || 'application/octet-stream', dataBase64: b64 })
      }).then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
      }).then(function (res) {
        if (res.ok && res.d && res.d.ok) {
          compMsg('✓ Sent to the housing office. They will review it and update your file.');
        } else {
          compMsg((res.d && res.d.error) || 'Upload failed. Please try again.', true);
        }
      }).catch(function () { compMsg('Upload failed. Please try again.', true); });
    };
    rd.onerror = function () { compMsg('Could not read that file.', true); };
    rd.readAsDataURL(f);
  }

  // Clear the stored session + sign out, returning to the login card.
  function signOut() {
    var tok = session && session.access_token;
    _clearPersisted();
    session = null; _compliance = null; _me = null; _team = null; _removeArmedKey = null; currentWO = null; workOrders = [];
    try {
      if (tok) fetch(SB + '/auth/v1/logout', {
        method: 'POST', headers: { 'apikey': ANON, 'Authorization': 'Bearer ' + tok }
      }).catch(function () { /* best-effort revoke */ });
    } catch (e) { /* ignore */ }
    hide('cp_app'); hide('cp_detail'); hide('cp_notlinked');
    hide('cp_step_code'); hide('cp_step_email');
    show('cp_login'); show('cp_step_phone');
    _authChannel = 'phone';
    setMsg('You have been signed out.');
  }

  function renderWorkOrders(rows) {
    workOrders = rows || [];
    el('cp_count').textContent = rows.length + (rows.length === 1 ? ' work order' : ' work orders');
    // Each row carries data-cpwo = its index into workOrders, so the delegated
    // click handler (wired in init) can open the right detail regardless of
    // which status section it lands in.
    function section(title, statusKey) {
      var list = rows.map(function (w, i) { return { w: w, i: i }; })
                     .filter(function (x) { return (x.w.status || 'active') === statusKey; });
      if (!list.length) return '';
      return '<h3 class="cp-h3">' + title + ' (' + list.length + ')</h3>' + list.map(function (x) {
        var w = x.w;
        return '<div class="cp-wo" data-cpwo="' + x.i + '"><div>'
             + '<div class="cp-wo-addr">' + esc(w.address || w.sow_unit_id || '') + '</div>'
             + '<div class="cp-wo-meta">#' + esc(w.sow_project_number || '') + '</div></div>'
             + '<span class="cp-wo-chev">&rsaquo;</span></div>';
      }).join('');
    }
    var html = section('Active', 'active') + section('In process', 'in_process')
             + section('Awaiting sign-off', 'awaiting_signoff') + section('Closed', 'closed');
    el('cp_list').innerHTML = html || '<div class="cp-empty">No work orders assigned to you yet.</div>';
  }

  // Work-order detail — what the contractor sees after tapping a property.
  // Reads the row's `data` jsonb (scope / dates / contact / documents) that the
  // staff client syncs into the RLS-scoped projection. Documents are LISTED in
  // Phase 1; download is wired in Phase 2 (signed-URL Edge Function).
  function setDetailMsg(m, isErr) {
    var e = el('cp_detail_msg'); if (!e) return;
    e.textContent = m || '';
    e.className = isErr ? 'cp-msg cp-err' : 'cp-msg';
  }

  // Fetch a short-lived signed URL for ONE work-order document from the
  // contractor-file Edge Function (which re-checks ownership server-side) and
  // open it. The tab is opened synchronously so pop-up blockers don't eat it.
  function downloadDocument(path) {
    if (!path || !session || !session.access_token || !currentWO) return;
    var win = window.open('', '_blank');
    setDetailMsg('Opening document...');
    fetch(SB + '/functions/v1/contractor-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ unitId: currentWO.sow_unit_id, projectNumber: currentWO.sow_project_number, path: path })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      if (res.ok && res.d && res.d.url) {
        if (win) { win.location = res.d.url; } else { window.location = res.d.url; }
        setDetailMsg('');
      } else {
        if (win) { try { win.close(); } catch (e) { /* ignore */ } }
        setDetailMsg('Could not open that document. Please contact the housing office.', true);
      }
    }).catch(function () {
      if (win) { try { win.close(); } catch (e) { /* ignore */ } }
      setDetailMsg('Could not open that document. Please contact the housing office.', true);
    });
  }

  function setUpMsg(m, isErr) {
    var e = el('cp_up_msg'); if (!e) return;
    e.textContent = m || '';
    e.className = isErr ? 'cp-msg cp-err' : 'cp-msg';
  }

  // Upload contractor photos / an invoice against the open work order. Each
  // file is base64'd and POSTed to contractor-upload, which re-checks ownership
  // server-side and files it to the unit's documents for staff. Sequential so a
  // batch of photos doesn't hammer the function.
  // Some files arrive with no type (common for photos synced from Google
  // Drive or a phone), which the server would refuse. Work it out from the
  // file name; null means it is not a photo or a PDF.
  var _EXT_TYPE = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
                    heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff', pdf: 'application/pdf' };
  function _fileType(f) {
    var t = String(f.type || '').toLowerCase();
    if (/^image\//.test(t) || t === 'application/pdf') return t;
    var m = /\.([a-z0-9]+)$/i.exec(f.name || '');
    return (m && _EXT_TYPE[m[1].toLowerCase()]) || null;
  }

  function uploadFiles(kind, files) {
    if (!files || !files.length || !currentWO || !session || !session.access_token) return;
    var all = Array.prototype.slice.call(files);
    var arr = all.filter(function (f) { return !!_fileType(f); });
    var skipped = all.filter(function (f) { return !_fileType(f); }).map(function (f) { return f.name || 'file'; });
    if (!arr.length) { setUpMsg('Only photos and PDFs can be sent. ' + skipped.join(', ') + (skipped.length === 1 ? ' is' : ' are') + ' not one of those.', true); return; }
    var reasons = [];
    var amount = '';
    if (kind === 'invoice') { var amtEl = el('cp_inv_amount'); amount = amtEl ? (amtEl.value || '') : ''; }
    var done = 0, failed = 0;
    var kindNoun = { invoice: 'invoice', photo: 'photo', wsib: 'WSIB document', insurance: 'insurance document' }[kind] || 'file';
    function finish() {
      setUpMsg((failed
        ? (done + ' sent, ' + failed + ' failed' + (reasons.length ? ' (' + reasons.join('; ') + ')' : '') + '. Please try the failed one(s) again or contact the office.')
        : ('✓ ' + done + ' ' + kindNoun + (done === 1 ? '' : 's') + ' sent to the housing office.'))
        + (skipped.length ? ' Not sent (not a photo or PDF): ' + skipped.join(', ') + '.' : ''),
        failed > 0 || skipped.length > 0);
      if (!failed && kind === 'invoice') { var a = el('cp_inv_amount'); if (a) a.value = ''; }
    }
    function next(i) {
      if (i >= arr.length) { finish(); return; }
      var f = arr[i];
      setUpMsg('Uploading ' + (i + 1) + ' of ' + arr.length + '...');
      var rd = new FileReader();
      rd.onload = function () {
        var b64 = String(rd.result || '').split(',').pop();
        fetch(SB + '/functions/v1/contractor-upload', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
          body: JSON.stringify({
            unitId: currentWO.sow_unit_id, projectNumber: currentWO.sow_project_number,
            kind: kind, filename: f.name, contentType: _fileType(f) || 'application/octet-stream',
            amount: amount, dataBase64: b64
          })
        }).then(function (r) {
          return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
        }).then(function (res) {
          if (res.ok && res.d && res.d.ok) done++;
          else { failed++; var why = (f.name || 'file') + ': ' + ((res.d && res.d.error) || 'not sent'); if (reasons.indexOf(why) === -1) reasons.push(why); }
          next(i + 1);
        })
          .catch(function () { failed++; next(i + 1); });
      };
      rd.onerror = function () { failed++; next(i + 1); };
      rd.readAsDataURL(f);
    }
    next(0);
  }

  // Post a note on the open work order. Recorded by contractor-upload (kind
  // note) to the housing-office audit trail + the work order. Optimistically
  // shown here right away.
  function sendNote() {
    var ta = el('cp_note_text');
    if (!ta || !currentWO || !session || !session.access_token) return;
    var text = (ta.value || '').trim();
    if (!text) { setUpMsg('Enter a note first.', true); return; }
    setUpMsg('Sending note...');
    fetch(SB + '/functions/v1/contractor-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ unitId: currentWO.sow_unit_id, projectNumber: currentWO.sow_project_number, kind: 'note', text: text })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      if (res.ok && res.d && res.d.ok) {
        if (!currentWO.data) currentWO.data = {};
        if (!Array.isArray(currentWO.data.contractorNotes)) currentWO.data.contractorNotes = [];
        currentWO.data.contractorNotes.push({ text: text, at: new Date().toISOString(), by: 'you' });
        var idx = workOrders.indexOf(currentWO);
        if (idx >= 0) showWorkOrder(idx);   // re-render with the new note
        setUpMsg('✓ Note sent.');
      } else {
        setUpMsg('Could not send the note. Please try again.', true);
      }
    }).catch(function () { setUpMsg('Could not send the note. Please try again.', true); });
  }

  // Report % complete on the open work order. Recorded by contractor-upload
  // (kind progress), which writes it to the SOW's work-progress field so the
  // housing office sees it, and mirrors it back onto this work order.
  function progMsg(m, isErr) {
    var e = el('cp_prog_msg'); if (!e) return;
    e.textContent = m || ''; e.className = isErr ? 'cp-msg cp-err' : 'cp-msg';
  }
  function updateProgress() {
    var range = el('cp_prog_range');
    if (!range || !currentWO || !session || !session.access_token) return;
    var pct = Math.max(0, Math.min(100, parseInt(range.value, 10) || 0));
    progMsg('Updating progress...');
    fetch(SB + '/functions/v1/contractor-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ unitId: currentWO.sow_unit_id, projectNumber: currentWO.sow_project_number, kind: 'progress', percent: pct })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      if (res.ok && res.d && res.d.ok) {
        var saved = (typeof res.d.percent === 'number') ? res.d.percent : pct;
        if (!currentWO.data) currentWO.data = {};
        currentWO.data.progressPercent = saved;
        progMsg('✓ Progress updated to ' + saved + '%.');
      } else {
        progMsg('Could not update progress. Please try again.', true);
      }
    }).catch(function () { progMsg('Could not update progress. Please try again.', true); });
  }

  // Mark the whole job complete and send it to the housing office for their
  // FINAL sign-off (contractor-upload kind=completion). This does NOT close the
  // job -- housing approves it. Moves the work order to "Awaiting sign-off".
  function completeMsg(m, isErr) {
    var e = el('cp_complete_msg'); if (!e) return;
    e.textContent = m || ''; e.className = isErr ? 'cp-msg cp-err' : 'cp-msg';
  }
  // Two-tap inline confirm instead of window.confirm(): an installed PWA / some
  // mobile webviews suppress window.confirm (it returns false), which silently
  // aborted "Mark work complete" -- the one contractor action that used it, so
  // completion appeared broken while progress/photos/notes (no confirm) worked.
  // First tap arms (shows a confirm message); second tap within the window sends.
  var _completeArmed = false, _completeArmTimer = null;
  function _disarmComplete() {
    _completeArmed = false;
    if (_completeArmTimer) { clearTimeout(_completeArmTimer); _completeArmTimer = null; }
  }
  function markComplete() {
    if (!currentWO || !session || !session.access_token) return;
    if (!_completeArmed) {
      _completeArmed = true;
      completeMsg('Tap "Mark work complete" again to confirm sending this to the housing office.');
      if (_completeArmTimer) clearTimeout(_completeArmTimer);
      _completeArmTimer = setTimeout(function () { _completeArmed = false; _completeArmTimer = null; completeMsg(''); }, 6000);
      return;
    }
    _disarmComplete();
    completeMsg('Sending…');
    fetch(SB + '/functions/v1/contractor-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ unitId: currentWO.sow_unit_id, projectNumber: currentWO.sow_project_number, kind: 'completion' })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      if (res.ok && res.d && res.d.ok) {
        if (!currentWO.data) currentWO.data = {};
        currentWO.data.completionRequested = true;
        currentWO.data.progressPercent = 100;
        currentWO.status = 'awaiting_signoff';
        var i = workOrders.indexOf(currentWO);
        if (i >= 0) showWorkOrder(i);   // re-render: now "Awaiting sign-off"
      } else {
        completeMsg((res.d && res.d.error) || 'Could not send. Please try again.', true);
      }
    }).catch(function () { completeMsg('Could not send. Please try again.', true); });
  }

  // Drag-and-drop + click-to-choose dropzone wired to a hidden <input type=file>.
  // Mirrors the admin control plane's uploader. drop -> onFiles(FileList);
  // click -> opens the file picker (whose own change handler runs the upload).
  // Per-element guard so re-renders of the detail wire each fresh dropzone once.
  function _wireDropzone(dzId, inputId, onFiles) {
    var dz = el(dzId), inp = el(inputId);
    if (!dz || !inp || dz.dataset.dzWired) return;
    dz.dataset.dzWired = '1';
    function hot(on) { dz.classList.toggle('hot', !!on); }
    dz.addEventListener('click', function () { inp.click(); });
    ['dragenter', 'dragover'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); hot(true); }); });
    ['dragleave', 'dragend'].forEach(function (ev) { dz.addEventListener(ev, function (e) { e.preventDefault(); e.stopPropagation(); hot(false); }); });
    dz.addEventListener('drop', function (e) {
      e.preventDefault(); e.stopPropagation(); hot(false);
      var dt = e.dataTransfer, files = dt && dt.files;
      if (files && files.length) { if (typeof onFiles === 'function') onFiles(files); return; }
      // Nothing usable came across. A Google Drive (or other website) tab hands
      // over a link instead of the file, and the browser can't download a
      // private Drive file for us, so say what to do instead.
      var types = dt && dt.types ? Array.prototype.slice.call(dt.types) : [];
      var link = types.indexOf('text/uri-list') !== -1 || types.indexOf('text/html') !== -1;
      setUpMsg(link
        ? 'That came across as a link, not a file. Photos dragged from Google Drive (or another website) in your browser can\'t be dropped here. Download them to your device first and drag them from there, or tap this box and choose them.'
        : 'Nothing to upload came across. Tap this box to choose your photos instead.', true);
    });
  }

  // A drop that misses the box would make the browser open the file and leave
  // the portal. Ignore drops anywhere else on the page.
  ['dragover', 'drop'].forEach(function (ev) {
    window.addEventListener(ev, function (e) {
      var t = /** @type {Element} */ (e.target);
      if (t && t.closest && t.closest('.cp-dropzone')) return;
      if (e.dataTransfer && Array.prototype.indexOf.call(e.dataTransfer.types || [], 'Files') !== -1) e.preventDefault();
    });
  });

  function showWorkOrder(idx) {
    var w = workOrders[idx];
    if (!w) return;
    currentWO = w;
    _disarmComplete();   // clear any armed "tap again to confirm" from another job
    var d = w.data || {};
    var statusLabel = ({ active: 'Active', in_process: 'In process', awaiting_signoff: 'Awaiting sign-off', closed: 'Closed' })[w.status || 'active'] || (w.status || '');
    // A completed / cancelled job is locked for progress, but invoices, photos
    // and notes stay open (the final invoice is sent after the work is done).
    var isClosed = ((w.status || 'active') === 'closed');
    function field(label, val) {
      if (!val) return '';
      return '<div class="cp-field"><div class="cp-field-l">' + esc(label) + '</div><div class="cp-field-v">' + esc(val) + '</div></div>';
    }
    var progPct = (typeof d.progressPercent === 'number') ? Math.max(0, Math.min(100, d.progressPercent)) : 0;
    var scope = Array.isArray(d.scopeItems) ? d.scopeItems : [];
    var scopeHtml = '<h3 class="cp-h3">Scope of work</h3>' + (scope.length
      ? scope.map(function (it) {
          return '<div class="cp-scope">' + (it.category ? '<div class="cp-scope-cat">' + esc(it.category) + '</div>' : '')
               + '<div>' + esc(it.description || '') + '</div></div>';
        }).join('')
      : '<div class="cp-empty">No scope items listed.</div>');
    var hs = Array.isArray(d.hsFlags) ? d.hsFlags : [];
    var hsHtml = hs.length
      ? '<h3 class="cp-h3">Health &amp; safety</h3><div class="cp-hs-row">'
        + hs.map(function (f) { return '<span class="cp-hs">&#9888; ' + esc(f) + '</span>'; }).join('')
        + '</div>'
      : '';
    // One conversation thread, styled like the staff app's notes thread: the
    // housing office's note(s) and the contractor's replies in time order.
    // Office messages are the staff MR Notes (d.notes); the contractor's own are
    // contractorNotes. Rendered with the shared notesThreadHtml (shared.js) so it
    // matches the staff chat box exactly.
    var officeName = ((window.NATION_CONFIG && (window.NATION_CONFIG.short || window.NATION_CONFIG.display_name)) || 'Housing') + ' office';
    var cnotes = Array.isArray(d.contractorNotes) ? d.contractorNotes : [];
    var omsgs  = Array.isArray(d.officeMessages) ? d.officeMessages : [];
    var _thread = [];
    // Office side: the staff "Messages with Contractor" composer appends to
    // officeMessages[]; fall back to the legacy single notes string only when
    // there are no structured office messages yet (old work orders).
    if (omsgs.length) {
      omsgs.forEach(function (m) { _thread.push({ author: officeName, text: (m && m.text) || '', at: (m && m.at) || '' }); });
    } else if (d.notes) {
      _thread.push({ author: officeName, text: d.notes, at: '' });
    }
    cnotes.forEach(function (n) { _thread.push({ author: 'You', text: (n && n.text) || '', at: (n && n.at) || '' }); });
    // Interleave by timestamp so office and contractor messages read in order.
    _thread.sort(function (a, b) { return String(a.at || '').localeCompare(String(b.at || '')); });
    var messagesHtml = '<h3 class="cp-h3">Messages</h3>' + (typeof window.notesThreadHtml === 'function'
      ? window.notesThreadHtml(_thread, { order: 'asc', emptyText: 'No messages yet. Add a note below to start the conversation.' })
      : (_thread.length
          ? _thread.map(function (n) { return '<div class="cp-your-note"><strong>' + esc(n.author) + '</strong><br>' + esc((n && n.text) || '') + '</div>'; }).join('')
          : '<div class="cp-empty">No messages yet.</div>'));
    var docs = Array.isArray(d.documents) ? d.documents : [];
    var docsHtml = '<h3 class="cp-h3">Documents</h3>' + (docs.length
      ? docs.map(function (f) {
          // data-cpdoc carries the URI-encoded storage path; the delegated
          // handler decodes it and calls downloadDocument (ownership re-checked
          // server-side by the contractor-file Edge Function).
          return '<div class="cp-doc" data-cpdoc="' + encodeURIComponent(f.path || '') + '" role="button" tabindex="0">'
               + '<span>&#128196;</span><span class="cp-doc-name">' + esc(f.name || 'Document') + '</span>'
               + '<span class="cp-doc-dl">Download</span></div>';
        }).join('')
      : '<div class="cp-empty">No documents shared.</div>');
    el('cp_detail').innerHTML =
      '<button type="button" class="cp-back" data-cp-back>&larr; Back to work orders</button>'
      + '<h1>' + esc(w.address || w.sow_unit_id || '') + '</h1>'
      + '<p class="cp-sub">#' + esc(w.sow_project_number || '') + ' &middot; ' + esc(statusLabel) + '</p>'
      + field('Unit code', d.unitCode)
      + field('Tenant', d.tenantName)
      + field('Tenant phone', d.tenantPhone)
      + field('Key pickup', d.keyPickup)
      + field('Target start', d.targetStart)
      + field('Target completion', d.targetCompletion)
      + field('Condition', d.condition)
      + hsHtml
      + field('Housing contact', d.contactName)
      + field('Contact phone', d.contactPhone)
      + scopeHtml
      + docsHtml
      + '<div class="cp-msg" id="cp_detail_msg"></div>'
      + '<h3 class="cp-h3">Progress</h3>'
      + (isClosed
          ? '<div class="cp-note">This job is marked complete &mdash; ' + progPct + '% reported. Progress can no longer be changed.</div>'
          : ('<div class="cp-prog-row">'
            +   '<input type="range" id="cp_prog_range" min="0" max="100" step="5" value="' + progPct + '" class="cp-prog-range" aria-label="Percent complete"/>'
            +   '<span class="cp-prog-val" id="cp_prog_val">' + progPct + '%</span>'
            + '</div>'
            + '<div class="cp-note">Report how far along the work is. Setting 100% tells the housing office it’s ready for their final sign-off &mdash; they mark the job complete.</div>'
            + '<div class="cp-upload-row"><button type="button" class="cp-upbtn" data-cp-progress="1">Update progress</button></div>'
            + '<div class="cp-msg" id="cp_prog_msg"></div>'))
      + (isClosed ? ''
          : (d.completionRequested
              ? '<div class="cp-note" style="margin-top:12px;">&#10003; You marked this job complete. It&rsquo;s with the housing office for their final sign-off.</div>'
              : '<h3 class="cp-h3">Finished?</h3>'
                + '<div class="cp-upload-row"><button type="button" class="cp-upbtn cp-primary" data-cp-complete="1">&#9989; Mark work complete</button></div>'
                + '<div class="cp-note">When the work is done, mark it complete to send it to the housing office for their final sign-off &mdash; they approve it to close the job.</div>'
                + '<div class="cp-msg" id="cp_complete_msg"></div>'))
      + messagesHtml
      + '<div id="cp_sub_status"></div>'
      + (isClosed ? '<div class="cp-note">✓ This job is marked complete. You can still send your <strong>final invoice</strong>, photos, or a note below.</div>' : '')
      + '<h3 class="cp-h3">Submit to the housing office</h3>'
      + '<div class="cp-dropzone" id="cp_dz_photo">'
      +   '<div class="cp-dz-ic">&#128228;</div>'
      +   '<div class="cp-dz-txt">Drag &amp; drop photos or PDFs here, or <b>tap to choose</b></div>'
      + '</div>'
      // Invoices are visible only to the account owner + teammates the owner has
      // granted (set on the staff Contractor card + the owner's portal toggles).
      + (_canSeeInv()
          ? ('<div class="cp-upload-row">'
            +   '<input id="cp_inv_amount" type="text" inputmode="decimal" placeholder="Invoice amount $" class="cp-inv-amt"/>'
            +   '<button type="button" class="cp-upbtn cp-primary" data-cp-upload="invoice">&#129534; Submit invoice</button>'
            + '</div>'
            + '<div class="cp-note">Invoices are sent to the housing office for review. Once approved, they are added to this job\'s payment schedule.</div>')
          : '')
      + '<div class="cp-upload-row">'
      +   '<textarea id="cp_note_text" rows="2" placeholder="Add a note for the housing office..." class="cp-note-input"></textarea>'
      + '</div>'
      + '<div class="cp-upload-row">'
      +   '<button type="button" class="cp-upbtn" data-cp-note="1">&#128221; Add note</button>'
      + '</div>'
      // WSIB / liability insurance are handled at the account level now (the
      // compliance card on the home screen, shown only when missing/expired) --
      // not per work order.
      + '<input type="file" id="cp_up_photo" accept="image/*,application/pdf" multiple class="hidden"/>'
      + '<input type="file" id="cp_up_invoice" accept="image/*,application/pdf" class="hidden"/>'
      + '<div class="cp-msg" id="cp_up_msg"></div>';
    hide('cp_app'); show('cp_detail');
    _wireDropzone('cp_dz_photo', 'cp_up_photo', function (files) { uploadFiles('photo', files); });
    loadSubmissionStatus(w);
    try { window.scrollTo(0, 0); } catch (e) { /* non-fatal */ }
  }

  // Reflect back the status of what this contractor has submitted on this work
  // order (RLS lets a contractor read their own contractor_submissions rows), so
  // they can see whether an invoice was approved. Best-effort: silent if the
  // table isn't there yet or the fetch fails.
  function loadSubmissionStatus(w) {
    var mount = el('cp_sub_status');
    if (!mount || !w || !session || !session.access_token) return;
    var q = SB + '/rest/v1/contractor_submissions?unit_id=eq.' + encodeURIComponent(w.sow_unit_id)
          + '&sow_project_number=eq.' + encodeURIComponent(w.sow_project_number)
          + '&order=created_at.desc&limit=50';
    fetch(q, { headers: { 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token } })
      .then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        if (!Array.isArray(rows) || !rows.length) { mount.innerHTML = ''; return; }
        // Hide invoice submissions from teammates without invoice access.
        if (!_canSeeInv()) rows = rows.filter(function (s) { return (s && s.kind) !== 'invoice'; });
        if (!rows.length) { mount.innerHTML = ''; return; }
        var lbl = {
          invoice:   { pending: 'Awaiting review', approved: 'Approved', rejected: 'Not accepted', 'new': 'Sent' },
          photo:     { 'new': 'Sent', read: 'Reviewed' },
          note:      { 'new': 'Sent', read: 'Reviewed' },
          wsib:      { 'new': 'Sent', read: 'Reviewed' },
          insurance: { 'new': 'Sent', read: 'Reviewed' }
        };
        var icon = { invoice: '🧾', photo: '📷', note: '📝', wsib: '🛡️', insurance: '🛡️' };
        var cls = { pending: 'cp-st-pending', approved: 'cp-st-ok', rejected: 'cp-st-no', read: 'cp-st-ok', 'new': 'cp-st-pending' };
        mount.innerHTML = '<h3 class="cp-h3">Your submissions</h3>'
          + rows.map(function (s) {
              var k = s.kind || 'note';
              var when = s.created_at ? String(s.created_at).slice(0, 10) : '';
              var name = (k === 'note') ? (s.text || '') : (s.file_name || '');
              var amt = (k === 'invoice' && s.amount != null && s.amount !== '') ? (' · $' + s.amount) : '';
              var stTxt = (lbl[k] && lbl[k][s.status]) || s.status || '';
              return '<div class="cp-subrow">'
                + '<span class="cp-sub-ic">' + (icon[k] || '') + '</span>'
                + '<span class="cp-sub-name">' + esc(name + amt) + '</span>'
                + '<span class="cp-sub-when">' + esc(when) + '</span>'
                + '<span class="cp-sub-st ' + (cls[s.status] || '') + '">' + esc(stTxt) + '</span>'
                + '</div>';
            }).join('');
      })
      .catch(function () { /* non-fatal */ });
  }

  // Invoice visibility for this login. Only the account owner and teammates the
  // owner has granted may see invoices. Fails OPEN when _me is absent (older
  // function) or no owner is designated yet (_me.canSeeInvoices === true).
  function _canSeeInv() { return !_me || _me.canSeeInvoices !== false; }

  // Owner-only crew manager: add/remove crew members and toggle who can see
  // invoices. Renders into #cp_team_manage from _team (contractor-claim returns
  // it only when this login is the owner). Non-owners instead keep the staff-
  // approved "request access" form (#cp_tm_request), which this hides for owners.
  function renderTeam() {
    var mount = el('cp_team_manage');
    var req = el('cp_tm_request');
    var owner = !!(_me && _me.isOwner);
    if (req) req.style.display = owner ? 'none' : '';
    if (!mount) return;
    if (!owner) { mount.innerHTML = ''; return; }
    var mates = (Array.isArray(_team) ? _team : []).filter(function (m) { return !m.isOwner; });
    var rowsHtml = mates.length
      ? mates.map(function (m) {
          if (_removeArmedKey === m.key) {
            return '<div class="cp-acc-row"><span class="cp-acc-name">Remove ' + esc(m.name || m.key) + '?</span>'
                 + '<button type="button" class="cp-acc-rm-btn" data-cp-removecrew-yes="1" data-key="' + esc(m.key) + '">Yes, remove</button>'
                 + '<button type="button" class="cp-acc-btn" data-cp-removecrew-cancel="1">Cancel</button></div>';
          }
          var on = !!m.canSeeInvoices;
          return '<div class="cp-acc-row"><span class="cp-acc-name">' + esc(m.name || m.key) + '</span>'
               + '<button type="button" class="cp-acc-btn' + (on ? ' on' : '') + '" '
               +   'data-cp-invaccess="1" data-key="' + esc(m.key) + '" data-allow="' + (on ? '0' : '1') + '">'
               +   (on ? 'Can see invoices' : 'No invoice access') + '</button>'
               + '<button type="button" class="cp-acc-rm-btn" data-cp-removecrew="1" data-key="' + esc(m.key) + '">Remove</button></div>';
        }).join('')
      : '<div class="cp-note">No crew members yet. Add one below.</div>';
    mount.innerHTML = '<div class="cp-acc"><h4>Your crew</h4>'
      + '<p class="cp-note">You’re the account owner. Add or remove crew members and choose who can see invoices — you can always see them. New members sign in with their own mobile number or email.</p>'
      + rowsHtml
      + '<div class="cp-oc-add">'
      +   '<input id="cp_oc_name" type="text" placeholder="Full name" autocomplete="off"/>'
      +   '<input id="cp_oc_phone" type="tel" inputmode="tel" placeholder="Mobile (optional if email given)" autocomplete="off"/>'
      +   '<input id="cp_oc_email" type="email" inputmode="email" placeholder="Email (optional if mobile given)" autocomplete="off"/>'
      +   '<button type="button" class="cp-tm-send" data-cp-addcrew="1">Add crew member</button>'
      + '</div>'
      + '<div class="cp-msg" id="cp_acc_msg"></div></div>';
  }

  function _accMsg(m, isErr) {
    var e = el('cp_acc_msg'); if (!e) return;
    e.textContent = m || ''; e.className = isErr ? 'cp-msg cp-err' : 'cp-msg';
  }

  // Owner adds a crew member directly (contractor-upload kind=owner_add_person):
  // the function re-verifies ownership, adds them to the contractor record and
  // writes a sign-in invite -- no staff approval step.
  function addCrew() {
    if (!session || !session.access_token) return;
    var name  = (el('cp_oc_name')  || {}).value || '';
    var phone = (el('cp_oc_phone') || {}).value || '';
    var email = (el('cp_oc_email') || {}).value || '';
    name = name.trim(); phone = phone.trim(); email = email.trim().toLowerCase();
    if (!name) { _accMsg('Enter the crew member’s full name.', true); return; }
    var e164Phone = phone ? e164(phone) : '';
    if (phone && !e164Phone) { _accMsg('Enter a valid mobile number, or leave it blank and enter an email.', true); return; }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { _accMsg('Enter a valid email address.', true); return; }
    if (!e164Phone && !email) { _accMsg('Enter a mobile number or an email so they can sign in.', true); return; }
    _accMsg('Adding…');
    fetch(SB + '/functions/v1/contractor-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ kind: 'owner_add_person', personName: name, personPhone: e164Phone, personEmail: email })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      if (res.ok && res.d && res.d.ok) {
        if (Array.isArray(res.d.team)) _team = res.d.team;
        _removeArmedKey = null; renderTeam();
        _accMsg('✓ ' + name + ' can now sign in to the portal.');
      } else { _accMsg((res.d && res.d.error) || 'Could not add. Please try again.', true); }
    }).catch(function () { _accMsg('Could not add. Please try again.', true); });
  }

  // Owner removes a crew member (contractor-upload kind=owner_remove_person):
  // drops them from the record, deactivates their login, and voids any unused
  // invite. Called on the second (confirm) tap.
  function removeCrew(key) {
    if (!key || !session || !session.access_token) return;
    _accMsg('Removing…');
    fetch(SB + '/functions/v1/contractor-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ kind: 'owner_remove_person', targetKey: key })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      _removeArmedKey = null;
      if (res.ok && res.d && res.d.ok) {
        if (Array.isArray(res.d.team)) _team = res.d.team;
        renderTeam(); _accMsg('✓ Removed.');
      } else { renderTeam(); _accMsg((res.d && res.d.error) || 'Could not remove. Please try again.', true); }
    }).catch(function () { _removeArmedKey = null; renderTeam(); _accMsg('Could not remove. Please try again.', true); });
  }

  // Owner toggles a teammate's invoice access (contractor-upload
  // kind=set_invoice_access). The function re-verifies ownership server-side and
  // returns the refreshed team.
  function setInvoiceAccess(key, allow) {
    if (!key || !session || !session.access_token) return;
    _accMsg('Saving…');
    fetch(SB + '/functions/v1/contractor-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ kind: 'set_invoice_access', targetKey: key, allow: !!allow })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      if (res.ok && res.d && res.d.ok) {
        if (Array.isArray(res.d.team)) _team = res.d.team;
        renderTeam();
      } else {
        _accMsg((res.d && res.d.error) || 'Could not update. Please try again.', true);
      }
    }).catch(function () { _accMsg('Could not update. Please try again.', true); });
  }

  function backToWorkOrders() { hide('cp_detail'); show('cp_app'); }

  // ── "My team" — request to add a key person ───────────────────────────────
  function tmMsg(m, isErr) {
    var e = el('cp_tm_msg'); if (!e) return;
    e.textContent = m || ''; e.className = isErr ? 'cp-msg cp-err' : 'cp-msg';
  }

  // Submit a request for staff to grant a colleague portal access. Posts to
  // contractor-upload (kind=add_person); the Edge Function resolves THIS
  // contractor server-side and files a pending request to the staff worklist.
  function submitAddPerson() {
    if (!session || !session.access_token) return;
    var name  = (el('cp_tm_name')  || {}).value || '';
    var phone = (el('cp_tm_phone') || {}).value || '';
    var email = (el('cp_tm_email') || {}).value || '';
    var role  = (el('cp_tm_role')  || {}).value || '';
    name = name.trim(); phone = phone.trim(); email = email.trim().toLowerCase(); role = role.trim();
    if (!name)  { tmMsg('Enter the person’s full name.', true); return; }
    // A teammate can sign in by mobile OR email, so require at least one.
    var e164Phone = phone ? e164(phone) : '';
    if (phone && !e164Phone) { tmMsg('Enter a valid mobile number, or leave it blank and enter an email.', true); return; }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { tmMsg('Enter a valid email address.', true); return; }
    if (!e164Phone && !email) { tmMsg('Enter a mobile number or an email so they can sign in.', true); return; }
    tmMsg('Sending request…');
    fetch(SB + '/functions/v1/contractor-upload', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token },
      body: JSON.stringify({ kind: 'add_person', personName: name, personPhone: e164Phone, personEmail: email, personRole: role })
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; });
    }).then(function (res) {
      if (res.ok && res.d && res.d.ok) {
        tmMsg('✓ Request sent to the housing office. We’ll let you know once it’s approved.');
        ['cp_tm_name', 'cp_tm_phone', 'cp_tm_email', 'cp_tm_role'].forEach(function (id) { var i = el(id); if (i) i.value = ''; });
        loadPeopleRequests();
      } else {
        tmMsg((res.d && res.d.error) || 'Could not send the request. Please try again.', true);
      }
    }).catch(function () { tmMsg('Could not send the request. Please try again.', true); });
  }

  // Reflect back this contractor's own requests (RLS returns only their rows).
  function loadPeopleRequests() {
    var mount = el('cp_tm_list');
    if (!mount || !session || !session.access_token) return;
    fetch(SB + '/rest/v1/contractor_people_requests?select=name,phone,role,status,created_at&order=created_at.desc&limit=25', {
      headers: { 'apikey': ANON, 'Authorization': 'Bearer ' + session.access_token }
    }).then(function (r) { return r.ok ? r.json() : []; })
      .then(function (rows) {
        if (!Array.isArray(rows) || !rows.length) { mount.innerHTML = ''; return; }
        var lbl = { pending: 'Awaiting review', approved: 'Approved', rejected: 'Not approved' };
        var cls = { pending: 'cp-st-pending', approved: 'cp-st-ok', rejected: 'cp-st-no' };
        mount.innerHTML = '<h3 class="cp-h3">Your requests</h3>' + rows.map(function (p) {
          var when = p.created_at ? String(p.created_at).slice(0, 10) : '';
          return '<div class="cp-tm-row">'
            + '<span class="cp-sub-name">' + esc((p.name || '') + (p.role ? ' · ' + p.role : '')) + '</span>'
            + '<span class="cp-sub-when">' + esc(when) + '</span>'
            + '<span class="cp-sub-st ' + (cls[p.status] || '') + '">' + esc(lbl[p.status] || p.status || '') + '</span>'
            + '</div>';
        }).join('');
      }).catch(function () { /* non-fatal */ });
  }

  function init() {
    if (!SB || !ANON) { setMsg('Portal is not configured for this nation.', true); return; }
    var s = el('cp_send'); if (s) s.addEventListener('click', requestCode);
    var se = el('cp_send_email'); if (se) se.addEventListener('click', requestEmailCode);
    var te = el('cp_to_email'); if (te) te.addEventListener('click', showEmailLogin);
    var tp = el('cp_to_phone'); if (tp) tp.addEventListener('click', showPhoneLogin);
    var v = el('cp_verify'); if (v) v.addEventListener('click', verifyCode);
    var rs = el('cp_resend'); if (rs) rs.addEventListener('click', resendCode);
    var b = el('cp_back'); if (b) b.addEventListener('click', function () {
      if (_resendTimer) { clearInterval(_resendTimer); _resendTimer = null; }
      hide('cp_step_code');
      show(_authChannel === 'email' ? 'cp_step_email' : 'cp_step_phone');
      setMsg('');
    });
    // "My team" — request to add a key person (delegated: the button lives in
    // cp_app alongside the work-order list).
    var appEl = el('cp_app');
    if (appEl) appEl.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest) return;
      if (e.target.closest('[data-cp-addperson]')) { submitAddPerson(); return; }
      var rfr = e.target.closest('[data-cp-refresh]');
      if (rfr) { refreshWorkOrders(rfr); return; }
      if (e.target.closest('#cp_signout')) { signOut(); return; }
      var acc = e.target.closest('[data-cp-invaccess]');
      if (acc) { setInvoiceAccess(acc.getAttribute('data-key'), acc.getAttribute('data-allow') === '1'); return; }
      if (e.target.closest('[data-cp-addcrew]')) { addCrew(); return; }
      var rmc = e.target.closest('[data-cp-removecrew]');
      if (rmc) { _removeArmedKey = rmc.getAttribute('data-key'); renderTeam(); return; }
      var rmcy = e.target.closest('[data-cp-removecrew-yes]');
      if (rmcy) { removeCrew(rmcy.getAttribute('data-key')); return; }
      if (e.target.closest('[data-cp-removecrew-cancel]')) { _removeArmedKey = null; renderTeam(); return; }
      var cup = e.target.closest('[data-cp-cupload]');
      if (cup) {
        var k = cup.getAttribute('data-cp-cupload');   // wsib | insurance
        var inp = el('cp_up_c_' + k);
        if (inp) inp.click();
        return;
      }
    });
    // Compliance file pickers (account-level WSIB / insurance) live in the home
    // card; one delegated change listener catches both across re-renders.
    if (appEl) appEl.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.id || t.id.indexOf('cp_up_c_') !== 0) return;
      var kind = t.id.slice(8);   // wsib | insurance
      if (['wsib', 'insurance'].indexOf(kind) === -1) return;
      uploadComplianceFiles(kind, t.files); t.value = '';
    });
    // Tap a work order -> detail; delegated so it survives list re-renders.
    var listEl = el('cp_list');
    if (listEl) listEl.addEventListener('click', function (e) {
      var row = e.target && e.target.closest ? e.target.closest('.cp-wo') : null;
      if (!row) return;
      var idx = parseInt(row.getAttribute('data-cpwo'), 10);
      if (!isNaN(idx)) showWorkOrder(idx);
    });
    var detailEl = el('cp_detail');
    if (detailEl) detailEl.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest) return;
      if (e.target.closest('[data-cp-back]')) { backToWorkOrders(); return; }
      var up = e.target.closest('[data-cp-upload]');
      if (up) {
        var k = up.getAttribute('data-cp-upload');
        var inp = el('cp_up_' + k);   // cp_up_photo | cp_up_invoice | cp_up_wsib | cp_up_insurance
        if (inp) inp.click();
        return;
      }
      if (e.target.closest('[data-cp-note]'))     { sendNote(); return; }
      if (e.target.closest('[data-cp-progress]')) { updateProgress(); return; }
      if (e.target.closest('[data-cp-complete]')) { markComplete(); return; }
      var doc = e.target.closest('.cp-doc[data-cpdoc]');
      if (doc) {
        var p = doc.getAttribute('data-cpdoc');
        if (p) downloadDocument(decodeURIComponent(p));
      }
    });
    // Live % label as the contractor drags the progress slider.
    if (detailEl) detailEl.addEventListener('input', function (e) {
      if (e.target && e.target.id === 'cp_prog_range') {
        var v = el('cp_prog_val'); if (v) v.textContent = (e.target.value || '0') + '%';
      }
    });
    // File-input change bubbles, so one delegated listener on the detail card
    // catches both the photo and the invoice picker across re-renders.
    if (detailEl) detailEl.addEventListener('change', function (e) {
      var t = e.target;
      if (!t || !t.id || t.id.indexOf('cp_up_') !== 0) return;
      var kind = t.id.slice(6);   // photo | invoice (WSIB/insurance are account-level now)
      if (['photo', 'invoice'].indexOf(kind) === -1) return;
      uploadFiles(kind, t.files); t.value = '';
    });
    applyNationBranding();
    _rehydrateSession();
  }

  // On load, restore a stored session (rolling 7 days) so the contractor isn't
  // asked to sign in again. If the access token is still valid, use it; if it
  // has expired, refresh it with the stored refresh token. Any failure clears
  // the stored session and falls back to the normal login card.
  function _rehydrateSession() {
    var rec = _loadPersisted();
    if (!rec) return;
    hide('cp_login');   // avoid a flash of the sign-in form while we restore
    var nowSec = Math.floor(Date.now() / 1000);
    var stillValid = rec.expires_at && (rec.expires_at - 60) > nowSec;
    if (stillValid) {
      session = { access_token: rec.access_token, refresh_token: rec.refresh_token, expires_at: rec.expires_at };
      _persistSession();   // re-stamp savedAt -> rolling 7-day window
      claimAndLoad();
      return;
    }
    if (rec.refresh_token) {
      _refreshSession(rec.refresh_token).then(function (d) {
        session = d; _persistSession(); claimAndLoad();
      }).catch(function () { _clearPersisted(); show('cp_login'); });
      return;
    }
    _clearPersisted(); show('cp_login');
  }

  // Brand the portal dynamically from the resolved nation (name + colour +
  // logo), the same NATION_CONFIG the staff app and other public pages use, so
  // a new nation is themed automatically from its registry entry — nothing here
  // is CLFN-specific. No colour literals live in this file (the accent value is
  // the nation's own; the on-accent text colour is chosen in CSS via the
  // data-accent flag), so the colour guard stays clean.
  function applyNationBranding() {
    var nc = window.NATION_CONFIG || {};
    try {
      el('cp_brand').textContent = (nc.display_name || nc.short || 'Housing') + ' — Contractor Portal';
    } catch (e) { /* keep default brand */ }
    try {
      if (nc.primary_color) {
        var root = document.documentElement;
        root.style.setProperty('--cp-accent', nc.primary_color);
        // Pick readable text on the accent fill: dark text on a light colour,
        // light text on a dark one. CSS owns the two ink values.
        root.setAttribute('data-accent', _isLightColor(nc.primary_color) ? 'light' : 'dark');
      }
    } catch (e) { /* keep default accent */ }
    try {
      var logoEl = el('cp_logo');
      if (logoEl && nc.logo) {
        var img = document.createElement('img');
        img.alt = ''; img.src = nc.logo;
        logoEl.appendChild(img);
        logoEl.style.display = 'block';
      }
    } catch (e) { /* no logo is fine */ }
  }

  // Relative-luminance test on a #rgb / #rrggbb string (no colour literals).
  function _isLightColor(hex) {
    var c = String(hex || '').trim().replace(/^#/, '');
    if (c.length === 3) c = c.charAt(0) + c.charAt(0) + c.charAt(1) + c.charAt(1) + c.charAt(2) + c.charAt(2);
    if (c.length !== 6) return false;
    var r = parseInt(c.substr(0, 2), 16), g = parseInt(c.substr(2, 2), 16), b = parseInt(c.substr(4, 2), 16);
    if (isNaN(r) || isNaN(g) || isNaN(b)) return false;
    var L = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
    return L > 0.6;
  }

  if (document.readyState !== 'loading') init();
  else document.addEventListener('DOMContentLoaded', init);
})();
