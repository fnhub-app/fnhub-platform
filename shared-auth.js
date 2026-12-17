// @ts-check
/* ============================================================
 * shared-auth.js — CLFN Housing Suite
 * Session management, authentication state, role resolution
 * ============================================================
 * Depends on: shared-config.js (SUPABASE_URL, SUPABASE_ANON, HOUSING_SESSION)
 * Load order: shared.js → shared-config.js → THIS FILE → shared-ui.js → shared-data.js
 *
 * Exposes (on window):
 *   window.CLFN_AUTH        — auth state object with setSession / clearSession / getRole
 *   window.HOUSING_SESSION  — mutable session bag (email, name, role, accessToken)
 *   window.HOUSING_HEADERS  — Supabase REST headers (kept in sync with auth state)
 *   window.currentRole      — canonical role string (always read from here)
 *   window._realRole        — actual authenticated role (honours view-as separation)
 *   window._viewAsRole      — ED "view as" role override ('' = not overriding)
 *
 *   resolveHousingRole()    — async; looks up staff table, sets role globals
 *   doLogout()              — async; signs out, clears state, fires onLogout hook
 *   _clearLocalClientState()— wipes localStorage, sessionStorage, window caches
 *
 * Page-specific logout behaviour:
 *   Register a callback before calling doLogout():
 *     window._onLogout = function() { showLoginScreen(); applications = []; };
 *   shared-auth.js calls it automatically after clearing state.
 * ============================================================ */

// ── Session bag ─────────────────────────────────────────────────────────────
// Mutable object — auth layer writes to it; app layer reads from it.
// Never cache a copy; always read the current reference.
/** @type {HousingSession} */
var HOUSING_SESSION = { email: '', name: '', role: '', accessToken: '' };

// ── Supabase REST headers ───────────────────────────────────────────────────
// Rebuilt on login (Bearer = user access token) and on logout (Bearer = anon).
// Guard against SUPABASE_ANON being undefined if shared-config.js failed to load.
if (typeof SUPABASE_ANON === 'undefined') {
  console.error('[CLFN] FATAL: shared-config.js did not load before shared-auth.js. Check your <script> tags and that shared-config.js is accessible.');
}
/** @type {Record<string, string>} */
var HOUSING_HEADERS = {
  'apikey':        (typeof SUPABASE_ANON !== 'undefined' ? SUPABASE_ANON : ''),
  'Authorization': 'Bearer ' + (typeof SUPABASE_ANON !== 'undefined' ? SUPABASE_ANON : ''),
  'Content-Type':  'application/json'
};

// ── Role globals ────────────────────────────────────────────────────────────
window.currentRole  = 'housing_employee_l1'; // effective role (may be view-as)
window._realRole    = null;                   // actual authenticated role
window._viewAsRole  = '';                     // '' = not using view-as

// ── CLFN_AUTH ───────────────────────────────────────────────────────────────
// Central auth state object. All session reads should go through here or
// window.currentRole. Direct reads of HOUSING_SESSION are also fine.
window.CLFN_AUTH = /** @type {any} */ ({
  currentRole:     'housing_employee_l1',
  isAuthenticated: false,

  // ── Called on logout ────────────────────────────────────────────────────
  clearSession: function() {
    this.currentRole     = 'housing_employee_l1';
    this.isAuthenticated = false;
    window.currentRole   = 'housing_employee_l1';
    window._realRole     = null;
    window._viewAsRole   = '';
    console.log('[CLFN] Session cleared');
  }
});

// ── Access-token refresh ─────────────────────────────────────────────────────
// The Supabase access token (JWT) expires (default ~1h). Without refreshing it,
// long sessions — and especially mobile devices that sleep and wake — start
// failing authenticated calls (e.g. Storage uploads: 403 "exp claim timestamp
// check failed"). We keep the refresh_token + expiry and proactively refresh
// before expiry, on boot, and whenever the tab regains focus. Fail-safe: a
// failed refresh never disturbs the existing (possibly stale) session.
var _TOKEN_REFRESH_BUFFER_MS = 120000; // refresh ~2 min before expiry
var _tokenRefreshTimer = null;

function _hydrateTokenMeta() {
  try {
    if (!HOUSING_SESSION.refreshToken) {
      var rt = sessionStorage.getItem('clfn_housing_refresh');
      if (rt) HOUSING_SESSION.refreshToken = rt;
    }
    if (!HOUSING_SESSION.tokenExp) {
      var ex = parseInt(sessionStorage.getItem('clfn_housing_token_exp') || '0', 10);
      if (ex) HOUSING_SESSION.tokenExp = ex;
    }
  } catch (e) {}
}

// ── Persisted ("remember this device") session ───────────────────────────────
// By default the auth token lives only in sessionStorage, which is PER TAB. A
// Maintenance Request / RFQ / application email link opens in a NEW tab, which
// therefore starts unauthenticated and bounces to the login screen even when the
// user is signed in elsewhere. To let an email link open straight into the app
// on the SAME DEVICE, we mirror the session into localStorage (shared across
// tabs, survives tab close) and rehydrate sessionStorage from it on boot.
//
// Security (this is the "persist session on device" option): the persisted copy
// is cleared on EVERY sign-out path -- the logout button (_clearLocalClientState),
// the idle timeout (_idleLogout) and a dead/expired session (_handleSessionExpired)
// -- so persistence never defeats those. It also self-expires after
// _PERSIST_MAX_AGE_MS so an abandoned session on a shared device can't linger.
var _PERSIST_KEYS = ['clfn_housing_token','clfn_housing_refresh','clfn_housing_token_exp',
                     'clfn_housing_role','clfn_housing_name','clfn_housing_email_session'];
var _PERSIST_AT_KEY     = 'clfn_housing_persist_at';
var _PERSIST_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

// Snapshot the current sessionStorage auth keys into localStorage (+ a
// timestamp). No-op when there's no token to persist.
function _persistSession() {
  try {
    if (!sessionStorage.getItem('clfn_housing_token')) return;
    _PERSIST_KEYS.forEach(function(k){
      try { var v = sessionStorage.getItem(k); if (v != null) localStorage.setItem(k, v); } catch(e) {}
    });
    try { localStorage.setItem(_PERSIST_AT_KEY, String(Date.now())); } catch(e) {}
  } catch(e) {}
}
window._persistSession = _persistSession;

// Remove the persisted copy. Called on every sign-out path.
function _clearPersistedSession() {
  try {
    _PERSIST_KEYS.concat([_PERSIST_AT_KEY]).forEach(function(k){ try { localStorage.removeItem(k); } catch(e) {} });
  } catch(e) {}
}
window._clearPersistedSession = _clearPersistedSession;

// Fill this tab's empty sessionStorage from the persisted copy (e.g. a fresh tab
// opened from an email link). Runs at shared-auth load, before the page-init
// scripts read sessionStorage. Skips the post-logout/timeout login screen so a
// just-cleared session is never resurrected (those paths also clear the copy),
// and drops a copy older than the max age. Returns true if it filled a token.
function _rehydrateSessionFromPersist() {
  try {
    if (sessionStorage.getItem('clfn_housing_token')) return false; // this tab already signed in
    var qs = (typeof window !== 'undefined' && window.location && window.location.search) || '';
    if (/[?&](timeout|loggedout)=1/.test(qs)) return false;
    var tok = localStorage.getItem('clfn_housing_token');
    if (!tok) return false;
    var at = parseInt(localStorage.getItem(_PERSIST_AT_KEY) || '0', 10);
    if (!at || (Date.now() - at) > _PERSIST_MAX_AGE_MS) { _clearPersistedSession(); return false; }
    _PERSIST_KEYS.forEach(function(k){
      try { var v = localStorage.getItem(k); if (v != null) sessionStorage.setItem(k, v); } catch(e) {}
    });
    return true;
  } catch(e) { return false; }
}
window._rehydrateSessionFromPersist = _rehydrateSessionFromPersist;

// Run the rehydration once, now, at shared-auth load — before page-init scripts
// (housing-init.js, renos.html, …) read sessionStorage for the token.
try { _rehydrateSessionFromPersist(); } catch(e) {}

// Apply a token payload ({access_token, refresh_token, expires_in}) to the
// session + headers + sessionStorage. Returns true on success.
function _applyTokenPayload(data) {
  if (!data || !data.access_token) return false;
  HOUSING_SESSION.accessToken = data.access_token;
  HOUSING_HEADERS['Authorization'] = 'Bearer ' + data.access_token;
  if (data.refresh_token) HOUSING_SESSION.refreshToken = data.refresh_token;
  HOUSING_SESSION.tokenExp = Date.now() + ((data.expires_in || 3600) * 1000);
  try {
    sessionStorage.setItem('clfn_housing_token', data.access_token);
    if (data.refresh_token) sessionStorage.setItem('clfn_housing_refresh', data.refresh_token);
    sessionStorage.setItem('clfn_housing_token_exp', String(HOUSING_SESSION.tokenExp));
  } catch (e) {}
  // Mirror the refreshed token into the persisted device copy so a later email
  // link opens with a current token (no-op if nothing is persisted yet — the
  // full copy is written at login once email/role/name are resolved).
  try { _persistSession(); } catch (e) {}
  return true;
}
window._applyTokenPayload = _applyTokenPayload;

// Dedupe concurrent refreshes. The scheduled timer, the visibilitychange handler
// and the 401 interceptor can each fire a refresh at nearly the same moment;
// GoTrue rotates refresh tokens, so a second concurrent POST reuses a now-consumed
// token, fails, and would wrongly drive a session-expired logout even though the
// first refresh just minted a valid token. Share one in-flight promise.
var _refreshInFlight = null;
function refreshHousingToken() {
  if (_refreshInFlight) return _refreshInFlight;
  _refreshInFlight = _doRefreshHousingToken();
  var _clear = function(){ _refreshInFlight = null; };
  _refreshInFlight.then(_clear, _clear);
  return _refreshInFlight;
}
async function _doRefreshHousingToken() {
  _hydrateTokenMeta();
  var rt = HOUSING_SESSION.refreshToken;
  if (!rt || typeof SUPABASE_URL === 'undefined') return false;
  try {
    var r = await fetch(SUPABASE_URL + '/auth/v1/token?grant_type=refresh_token', {
      method:  'POST',
      headers: { 'apikey': SUPABASE_ANON, 'Content-Type': 'application/json' },
      body:    JSON.stringify({ refresh_token: rt })
    });
    if (!r.ok) { console.warn('[auth] token refresh failed:', r.status); return false; }
    var data = await r.json();
    if (!_applyTokenPayload(data)) return false;
    scheduleTokenRefresh();
    return true;
  } catch (e) {
    console.warn('[auth] token refresh error:', e);
    return false;
  }
}
window.refreshHousingToken = refreshHousingToken;

// Arm a one-shot timer to refresh shortly before the token expires.
function scheduleTokenRefresh() {
  _hydrateTokenMeta();
  if (_tokenRefreshTimer) { clearTimeout(_tokenRefreshTimer); _tokenRefreshTimer = null; }
  if (!HOUSING_SESSION.refreshToken || !HOUSING_SESSION.tokenExp) return;
  var delay = HOUSING_SESSION.tokenExp - Date.now() - _TOKEN_REFRESH_BUFFER_MS;
  if (delay < 0) delay = 0;
  if (delay > 86400000) delay = 86400000; // setTimeout sanity cap
  _tokenRefreshTimer = setTimeout(function () { refreshHousingToken(); }, delay);
}
window.scheduleTokenRefresh = scheduleTokenRefresh;

function stopTokenRefresh() {
  if (_tokenRefreshTimer) { clearTimeout(_tokenRefreshTimer); _tokenRefreshTimer = null; }
}

// Ensure the access token is usable right now; refresh if expired/near-expiry.
async function ensureFreshToken() {
  _hydrateTokenMeta();
  if (!HOUSING_SESSION.refreshToken) return false;
  if (!HOUSING_SESSION.tokenExp || (HOUSING_SESSION.tokenExp - Date.now()) < _TOKEN_REFRESH_BUFFER_MS) {
    return await refreshHousingToken();
  }
  return true;
}
window.ensureFreshToken = ensureFreshToken;

// Refresh when the tab/app regains focus — covers mobile devices whose timers
// are frozen while asleep, so the token is fresh before the user acts.
if (typeof document !== 'undefined' && document.addEventListener) {
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && HOUSING_SESSION && HOUSING_SESSION.email) {
      ensureFreshToken();
    }
  });
}

// ── resolveHousingRole ───────────────────────────────────────────────────────
// Called after navigation to a housing/renos page to re-establish the role
// from the staff table using the stored session token.
// Depends on: sbMapRole() from shared-data.js (loaded after this file).
async function resolveHousingRole() {
  window._booting = true;
  try {
    // Refresh the access token first if it's expired/near-expiry, then keep it
    // fresh for the rest of this page's lifetime. Prevents "exp claim" 403s.
    try { await ensureFreshToken(); } catch (e) {}
    scheduleTokenRefresh();
    // select=* (not a fixed column list) so newer columns like feature_access
    // load if present but a pre-migration DB still resolves cleanly.
    var r = await fetch(
      SUPABASE_URL + '/rest/v1/staff?select=*&email=eq.' +
      encodeURIComponent(HOUSING_SESSION.email) + '&is_active=eq.true',
      { headers: HOUSING_HEADERS }
    );
    // Distinguish "the server answered: no active staff row" from "the lookup
    // itself failed" — the two must NOT be conflated: no-row means this
    // authenticated account isn't staff (fail CLOSED, sign out), while a
    // transient failure must NOT log field staff out on a flaky connection
    // (fail SOFT into the least-privileged role, with a visible notice).
    var lookupOk = r.ok;
    var rows = lookupOk ? await r.json() : [];
    if (lookupOk && (!rows || !rows.length)) {
      // Authenticated, but not an active staff member. The old code silently
      // handed them a working L1 employee UI (RLS was the only real gate).
      console.warn('[HOUSING] authenticated user has no active staff row — signing out');
      try {
        ['clfn_housing_token','clfn_housing_refresh','clfn_housing_token_exp',
         'clfn_housing_role','clfn_housing_name','clfn_housing_email_session']
          .forEach(function(k){ try { sessionStorage.removeItem(k); } catch (e) {} });
      } catch (e) {}
      // Clear the persisted "remember this device" copy BEFORE navigating, and
      // land on index.html?loggedout=1 — otherwise _rehydrateSessionFromPersist
      // repopulates the token on the login screen and resurrects the session of
      // a just-deactivated account (and can bounce-loop). Mirrors the synchronous
      // teardown in _idleLogout / _handleSessionExpired.
      try { if (typeof _clearPersistedSession === 'function') _clearPersistedSession(); } catch (e) {}
      try { if (typeof doLogout === 'function') doLogout(); } catch (e) {}
      try { window.location.href = 'index.html?loggedout=1'; } catch (e) {}
      return;
    }
    if (rows && rows.length) {
      var staffRow    = rows[0];

      // Access expiry (Phase FA): deny past the expiry date, regardless of auth
      // method (password or magic link). Deny-by-date only — is_active is not
      // touched, so extending the date restores access immediately.
      if (_isStaffExpired(staffRow)) { _denyExpiredAccess(); return; }

      var housingRole = (typeof sbMapRole === 'function')
        ? sbMapRole(staffRow)
        : (staffRow.role || 'housing_employee_l1');

      // Per-user Feature Access (Phase FA): a non-empty array restricts this
      // user to those functions; null/absent = no restriction (full access).
      HOUSING_SESSION.featureAccess = Array.isArray(staffRow.feature_access) ? staffRow.feature_access : null;

      HOUSING_SESSION.name = staffRow.name || HOUSING_SESSION.name;
      HOUSING_SESSION.role = housingRole;
      // Custom position (Settings -> Nation -> Position names). staff.role stays
      // the BASE role (data access, RLS, every capability check); the position
      // only changes the displayed title and the person's approvals (see
      // APPROVAL_AUTHORITY.can). Absent column / null = no custom position.
      HOUSING_SESSION.position = (staffRow.position && String(staffRow.position).indexOf('pos_') === 0) ? String(staffRow.position) : null;
      window.currentPosition = HOUSING_SESSION.position;
      window.currentRole   = housingRole;
      window._realRole     = housingRole;
      window._viewAsRole   = '';
      window.CLFN_AUTH.isAuthenticated = true;
      window.CLFN_AUTH.currentRole     = housingRole;

      if (typeof switchRole === 'function') switchRole(housingRole);

      // Session is real — start the idle-logout watcher
      if (typeof startIdleTimer === 'function') startIdleTimer();

      // Record the sign-in once per browser session. This runs on every page's
      // boot, but the flag inside makes it idempotent — so a session *resume*
      // (token already in sessionStorage, app handed off straight to
      // housing.html without re-entering credentials) is captured too, not just
      // fresh sign-ins through startSignIn().
      _recordSessionLogin();

      // Feature-access page guard: a feature-restricted user who lands on a page
      // they aren't granted (nav hidden, but a direct URL still loads it) is
      // bounced to the home page. Only affects users with an explicit list.
      _enforcePageFeature();
    } else {
      // Lookup HTTP-failed (r.ok false) — transient. Fail soft to the
      // least-privileged role, but say so: a manager silently downgraded to
      // the L1 UI on a flaky boot had no idea why their nav/approvals vanished.
      console.warn('[HOUSING] staff lookup HTTP ' + r.status + ' — falling back to L1 for this session');
      HOUSING_SESSION.role = 'housing_employee_l1';
      window.currentRole   = 'housing_employee_l1';
      if (typeof showToast === 'function') showToast('Could not verify your role (connection issue) — limited access this session. Reload to retry.', { type: 'error' });
    }
  } catch(e) {
    console.warn('[HOUSING] role lookup failed:', e);
    HOUSING_SESSION.role = 'housing_employee_l1';
    window.currentRole   = 'housing_employee_l1';
    if (typeof showToast === 'function') showToast('Could not verify your role (connection issue) — limited access this session. Reload to retry.', { type: 'error' });
  } finally {
    window._booting = false;
  }
}

// ── Access expiry (deny-by-date) ──────────────────────────────────────────────
// True when the staff row carries an access_expires_at date that has passed.
// The date is INCLUSIVE — access works through the whole of that local day —
// so we deny only once the clock is at/after the following local midnight.
function _isStaffExpired(row) {
  var v = row && row.access_expires_at;
  if (!v) return false;
  var m = String(v).match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return false;
  var endOfDay = new Date(+m[1], (+m[2]) - 1, (+m[3]) + 1).getTime();
  return Date.now() >= endOfDay;
}
// Mirror the idle-logout teardown: clear tokens synchronously, fire logout
// detached, redirect to the login page with an expired notice. Sets a flag so an
// in-flight sign-in caller can bail instead of racing a redirect to the app.
function _denyExpiredAccess() {
  window._accessExpired = true;
  try { if (typeof _clearLocalClientState === 'function') _clearLocalClientState(); } catch (e) {}
  try {
    ['clfn_housing_token','clfn_housing_refresh','clfn_housing_token_exp',
     'clfn_housing_role','clfn_housing_name','clfn_housing_email_session']
      .forEach(function(k){ try { sessionStorage.removeItem(k); } catch (e) {} });
  } catch (e) {}
  try { if (typeof doLogout === 'function') doLogout(); } catch (e) {}
  try { window.location.href = 'index.html?expired=1'; } catch (e) {}
}
window._isStaffExpired = _isStaffExpired;
window._denyExpiredAccess = _denyExpiredAccess;

// ── _enforcePageFeature ───────────────────────────────────────────────────────
// Redirect a feature-restricted user off a page whose function they aren't
// granted. No-op for unrestricted users (the common case). Belt-and-suspenders
// to the nav hiding — closes the direct-URL hole for external accounts.
function _enforcePageFeature() {
  try {
    if (typeof window.isFeatureRestricted !== 'function' || !window.isFeatureRestricted()) return;
    var path = (location.pathname || '').toLowerCase();
    var MAP = {
      'inventory.html':   'inventory',
      'match.html':       'match',
      'renos.html':       'renovations',
      'rfq.html':         'rfq',
      'contractors.html': 'contractors',
      'inspections.html': 'inspections',
      'tenants.html':     'tenants',
      'finance.html':     'finance'
    };
    var feat = null;
    Object.keys(MAP).forEach(function(f){ if (path.indexOf(f) !== -1) feat = MAP[f]; });
    if (feat && typeof window.canUseFeature === 'function' && !window.canUseFeature(feat)) {
      try { sessionStorage.setItem('clfn_feature_denied', feat); } catch(e) {}
      location.href = 'housing.html';
    }
  } catch(e) {}
}
window._enforcePageFeature = _enforcePageFeature;

// ── _recordSessionLogin ──────────────────────────────────────────────────────
// Writes a single "Signed In" audit row per browser session. Guarded by the
// sessionStorage flag `clfn_login_audited` so the many resolveHousingRole()
// calls across page navigations within one session don't each write a row. The
// flag clears on browser close (sessionStorage is per-session) and on logout
// (see _clearLocalClientState / _idleLogout), so the next session start records
// a fresh login. Self-contained direct write (keepalive so it survives the
// sign-in redirect) — mirrors the logout write in doLogout().
function _recordSessionLogin() {
  try {
    if (sessionStorage.getItem('clfn_login_audited') === '1') return;
  } catch(e) {}
  var email = (HOUSING_SESSION && HOUSING_SESSION.email) || '';
  if (!email) return;
  try { sessionStorage.setItem('clfn_login_audited', '1'); } catch(e) {}
  try {
    fetch(SUPABASE_URL + '/rest/v1/housing_audit_log', {
      method:    'POST',
      keepalive: true,
      headers:   Object.assign({}, HOUSING_HEADERS, { 'Prefer': 'return=minimal' }),
      body:      JSON.stringify({
        entity_type: 'auth',
        entity_id:   'LOGIN',
        action:      'user_login',
        detail:      JSON.stringify({ detail: 'Signed in', name: (HOUSING_SESSION && HOUSING_SESSION.name) || '' }),
        actor:       email,
        created_at:  new Date().toISOString()
      })
    }).catch(function(e){ console.warn('[auth] login audit write failed:', e); });
  } catch(e) {}
}
window._recordSessionLogin = _recordSessionLogin;

// ── _clearLocalClientState ───────────────────────────────────────────────────
// Wipes all client-side state: localStorage keys, sessionStorage keys,
// and in-memory window caches. Called on logout and on session expiry.
function _clearLocalClientState() {
  // localStorage
  var lsKeys = [
    'clfn_applications', 'clfn_housing_units',
    'clfn_scoring_model', 'clfn_scoring_model_v2', 'clfn_scoring_tiers_v2',
    'clfn_budget_pools', 'clfn_reno_score_model_v3', 'clfn_unit_score_model',
    'clfn_housing_email'
  ];
  try { lsKeys.forEach(function(k) { try { localStorage.removeItem(k); } catch(e) {} }); } catch(e) {}

  // Persisted ("remember this device") session copy — so logout clears it too.
  try { if (typeof _clearPersistedSession === 'function') _clearPersistedSession(); } catch(e) {}

  // sessionStorage
  try {
    ['clfn_housing_token','clfn_housing_refresh','clfn_housing_token_exp',
     'clfn_housing_role','clfn_housing_name','clfn_housing_email_session',
     'clfn_logo_cache','clfn_logo_transparent','clfn_login_audited']
      .forEach(function(k) { try { sessionStorage.removeItem(k); } catch(e) {} });
  } catch(e) {}

  // In-memory window caches
  var winKeys = [
    '_contractors','_sowCache','_renoProgress','_appSettings','_renoBudget',
    '_unitPhotos','_staffCache','_editingUnitId','_rbaUnitId','_sowUnitId',
    '_currentDetailUnitId','_ctLastSaved','_pendingLookupUser','_currentScorecardApp',
    '_auStagedPhotos','_ueStagedPhotos','_rpPendingPhotos','_rpStoredPhotos',
    '_rpUnitId','_tenantFilesUnitId','_appFormReturnTo','_appFormReturnDrill','_appMenuId',
    '_userLookupTimer','_ctEditIdx','_ctFilter','_sowWasPreviouslySaved',
    '_sowAfterContractorSave','_rpAfterContractorSave','_printPanelDoc'
  ];
  winKeys.forEach(function(k) { try { window[k] = undefined; delete window[k]; } catch(e) {} });
}

// ── doLogout ─────────────────────────────────────────────────────────────────
// Signs the user out of Supabase, clears all client state, resets headers,
// then calls window._onLogout() if registered (page-specific: show login screen,
// clear data arrays, etc.).
// `reason` distinguishes a deliberate sign-out via the logout button (default)
// from an automatic idle-timeout sign-out ('idle'), so the two are recorded as
// separate audit events.
async function doLogout(reason) {
  stopIdleTimer();
  if (typeof stopTokenRefresh === 'function') stopTokenRefresh();

  // Audit the sign-out before tearing down the session — the user's token is
  // still valid in HOUSING_HEADERS at this point. Self-contained direct write
  // (matching the login write in auth-login.js) because shared-data.js's
  // auditEntry() isn't loaded on every page that can call doLogout. keepalive:true
  // lets the request survive the immediate redirect on an idle-timeout logout.
  try {
    var _isIdle = (reason === 'idle' || reason === 'timeout');
    var _logoutEmail = (HOUSING_SESSION && HOUSING_SESSION.email) || '';
    if (_logoutEmail) {
      fetch(SUPABASE_URL + '/rest/v1/housing_audit_log', {
        method:    'POST',
        keepalive: true,
        headers:   Object.assign({}, HOUSING_HEADERS, { 'Prefer': 'return=minimal' }),
        body:      JSON.stringify({
          entity_type: 'auth',
          entity_id:   'LOGOUT',
          action:      _isIdle ? 'user_logout_timeout' : 'user_logout',
          detail:      JSON.stringify({
            detail: _isIdle ? 'Signed out — idle timeout' : 'Signed out — logout button',
            name:   (HOUSING_SESSION && HOUSING_SESSION.name) || ''
          }),
          actor:       _logoutEmail,
          created_at:  new Date().toISOString()
        })
      }).catch(function(e){ console.warn('[auth] logout audit write failed:', e); });
    }
  } catch(e) {}

  try {
    await fetch(SUPABASE_URL + '/auth/v1/logout', { method: 'POST', headers: HOUSING_HEADERS });
  } catch(e) {}

  _clearLocalClientState();
  window.CLFN_AUTH.clearSession();

  HOUSING_SESSION = { email: '', name: '', role: '', accessToken: '' };
  HOUSING_HEADERS['Authorization'] = 'Bearer ' + SUPABASE_ANON;

  // Notify the page — each page registers window._onLogout to handle
  // page-specific teardown (show login screen, clear data arrays, etc.)
  if (typeof window._onLogout === 'function') {
    try { window._onLogout(); } catch(e) { console.warn('[auth] _onLogout error:', e); }
  }
}

// ── Idle timeout ─────────────────────────────────────────────────────────────
// Auto-logout after IDLE_TIMEOUT_MS of no user activity.
// startIdleTimer() is called automatically by setSession() and resolveHousingRole();
// stopIdleTimer() runs in doLogout(). Pages don't need to wire anything up.
//
// To customise per nation later, override window.IDLE_TIMEOUT_MS before
// shared-auth.js loads — or set it from NATION_CONFIG at boot.
window.IDLE_TIMEOUT_MS = window.IDLE_TIMEOUT_MS || 15 * 60 * 1000; // 15 min
var _idleTimer = null;
var _idleListenersAttached = false;
var _IDLE_EVENTS = ['mousemove', 'mousedown', 'keydown', 'touchstart', 'scroll', 'click'];

function _resetIdleTimer() {
  // Don't run the timer if nobody's logged in
  if (!HOUSING_SESSION || !HOUSING_SESSION.email) return;
  if (_idleTimer) clearTimeout(_idleTimer);
  _idleTimer = setTimeout(_idleLogout, window.IDLE_TIMEOUT_MS);
}

function _idleLogout() {
  console.log('[CLFN] Idle timeout — signing out');

  // 1. Immediately clear session tokens so any subsequent housing page loads
  //    bounce to login without waiting for network.
  try {
    ['clfn_housing_token','clfn_housing_refresh','clfn_housing_token_exp',
     'clfn_housing_role','clfn_housing_name',
     'clfn_housing_email_session','clfn_login_audited'].forEach(function(k){
      try { sessionStorage.removeItem(k); } catch(e) {}
    });
  } catch(e) {}
  // Clear the persisted device copy too, synchronously, BEFORE the redirect —
  // otherwise the next page load would rehydrate it and defeat the idle logout.
  try { if (typeof _clearPersistedSession === 'function') _clearPersistedSession(); } catch(e) {}

  // 2. Fire the full cleanup + Supabase sign-out in the background.
  //    We don't await it — the redirect below must not block on network.
  stopIdleTimer();
  if (typeof doLogout === 'function') {
    try { doLogout('idle').catch(function(e){ console.warn('[CLFN] idle doLogout:', e); }); } catch(e) {}
  }

  // 3. Navigate immediately. Pass ?timeout=1 so the login page can show a
  //    "session expired" message instead of a generic blank form.
  var path = window.location.pathname;
  var onLogin = /(?:^|\/)index\.html$/.test(path) || path === '/' || path === '';
  if (!onLogin) {
    window.location.href = 'index.html?timeout=1';
  }
}

// Before bouncing an unauthenticated user to the login screen, remember a deep
// link (e.g. the button in a Maintenance Request / RFQ / application email ->
// a specific record) so auth-login.js (_loginDest) returns them there after
// sign-in instead of the dashboard. Only a relative, same-origin app URL
// carrying a known entity param is stored; _loginDest re-validates + expires it.
//
// Two channels, both consumed by _loginDest: (1) localStorage, and (2) the
// RETURN value of this function -- an 'index.html?return=<dest>' URL the caller
// navigates to. The URL channel survives even when localStorage is unavailable
// or wiped (private mode, in-app webviews, a stale cached deep-link page),
// because the destination rides the redirect itself through a same-tab login.
// Returns null when there's no deep link to preserve (caller falls back to a
// plain 'index.html').
window._stashLoginReturn = function(){
  try {
    var qs = window.location.search || '';
    if (/[?&](sow|unit|rfq|openApp|openScorecard)=/.test(qs)) {
      var dest = (window.location.pathname.replace(/^\//, '') + qs).slice(0, 500);
      localStorage.setItem('clfn_login_return', JSON.stringify({ u: dest, t: Date.now() }));
      // Also remember an MR deep link specifically. If the return navigation
      // doesn't land the user back on the request (it drops to the dashboard),
      // the landing page reads this to surface a notification about the request
      // instead of a silent landing. Independent of clfn_login_return, which
      // _loginDest consumes on the way back. Cleared by whichever page handles
      // it (renos opens the MR, or housing.html shows the notice).
      try {
        var _p = new URLSearchParams(qs);
        if (_p.get('sow')) {
          localStorage.setItem('clfn_mr_notice', JSON.stringify({
            sow: _p.get('sow'), pn: _p.get('pn') || '', action: _p.get('action') || '', t: Date.now()
          }));
        }
      } catch(e) {}
      return 'index.html?return=' + encodeURIComponent(dest);
    }
  } catch(e) {}
  return null;
};

// Session/token-expiry teardown. When an authenticated Supabase call comes back
// 401 and the token can't be refreshed, the session is dead and the user is
// otherwise stranded on a page making failing calls. Mirror _idleLogout exactly
// (synchronous token clear -> detached sign-out -> immediate redirect; never
// await network before navigating) so they land on the login screen with the
// same "session expired" banner (?timeout=1). This is distinct from the slow-
// connection save timeout, which intentionally stays in the offline queue.
function _handleSessionExpired() {
  console.log('[CLFN] Session expired - signing out');
  try {
    ['clfn_housing_token','clfn_housing_refresh','clfn_housing_token_exp',
     'clfn_housing_role','clfn_housing_name',
     'clfn_housing_email_session','clfn_login_audited'].forEach(function(k){
      try { sessionStorage.removeItem(k); } catch(e) {}
    });
  } catch(e) {}
  // Clear the persisted device copy too, synchronously, BEFORE the redirect —
  // otherwise the next page load would rehydrate the dead session.
  try { if (typeof _clearPersistedSession === 'function') _clearPersistedSession(); } catch(e) {}
  stopIdleTimer();
  if (typeof doLogout === 'function') {
    try { doLogout('expired').catch(function(e){ console.warn('[CLFN] expired doLogout:', e); }); } catch(e) {}
  }
  var path = window.location.pathname;
  var onLogin = /(?:^|\/)index\.html$/.test(path) || path === '/' || path === '';
  if (!onLogin) {
    window.location.href = 'index.html?timeout=1';
  }
}
window._handleSessionExpired = _handleSessionExpired;

// Global 401 interceptor. Any authenticated Supabase REST / Storage / Edge
// Function call that returns 401 means the JWT is dead (PostgREST returns 403,
// not 401, for RLS/permission denials, so this won't fire on those). Try ONE
// token refresh; if it succeeds the session self-heals silently, if it fails
// the session is genuinely expired -> _handleSessionExpired() bounces to login.
// Guards: only Supabase URLs, never /auth/v1/ (so login + refresh failures don't
// trip it and there's no redirect loop), and only when we believed we had a
// session. Slow-save TIMEOUTS never reach here -- they reject locally and the
// degraded-mode/offline queue handles them.
(function(){
  if (typeof window === 'undefined' || !window.fetch || window._authFetchWrapped) return;
  window._authFetchWrapped = true;
  var _origFetch = window.fetch.bind(window);
  var _handling = false;
  window.fetch = function(input, init){
    return _origFetch(input, init).then(function(resp){
      try {
        if (resp && resp.status === 401 && !_handling
            && typeof SUPABASE_URL !== 'undefined' && SUPABASE_URL) {
          var url = (typeof input === 'string') ? input : (input && /** @type {Request} */ (input).url) || '';
          var isSb   = url.indexOf(SUPABASE_URL) === 0;
          var isAuth = url.indexOf('/auth/v1/') !== -1;
          var haveSession = !!(typeof HOUSING_SESSION !== 'undefined'
                               && HOUSING_SESSION && HOUSING_SESSION.accessToken);
          if (isSb && !isAuth && haveSession) {
            _handling = true;
            (typeof refreshHousingToken === 'function'
               ? refreshHousingToken() : Promise.resolve(false))
              .then(function(ok){
                if (ok) { _handling = false; }            // recovered silently
                else if (typeof _handleSessionExpired === 'function') _handleSessionExpired();
              })
              .catch(function(){
                if (typeof _handleSessionExpired === 'function') _handleSessionExpired();
              });
          }
        }
      } catch(e){}
      return resp;
    });
  };
})();

function startIdleTimer() {
  if (!HOUSING_SESSION || !HOUSING_SESSION.email) return;
  if (!_idleListenersAttached) {
    _IDLE_EVENTS.forEach(function(evt) {
      document.addEventListener(evt, _resetIdleTimer, { passive: true });
    });
    _idleListenersAttached = true;
  }
  _resetIdleTimer();
}

function stopIdleTimer() {
  if (_idleTimer) { clearTimeout(_idleTimer); _idleTimer = null; }
  if (_idleListenersAttached) {
    _IDLE_EVENTS.forEach(function(evt) {
      document.removeEventListener(evt, _resetIdleTimer);
    });
    _idleListenersAttached = false;
  }
}

// ════════════════════════════════════════════════════════════════════════════
// Two-factor authentication (TOTP) — Phase 1: OPT-IN.
// Direct GoTrue MFA REST (no SDK). Nothing here forces a factor, so no one can
// be locked out: a staff member enrolls from the avatar menu (openMfaSetup),
// and only THEN does login step up (_mfaLoginStepUp). Requires MFA to be
// enabled in the Supabase project (Auth settings). No colour literals — the
// modals use theme tokens (var(--...)) like the rest of the app.
// ════════════════════════════════════════════════════════════════════════════
function _mfaHeaders(token) {
  return { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON, 'Authorization': 'Bearer ' + token };
}
function _mfaEsc(s) { return (typeof escapeHtml === 'function') ? escapeHtml(String(s == null ? '' : s)) : String(s == null ? '' : s); }

// Timed fetch for the 2FA LISTING / POLICY reads only. Plain fetch() has no
// built-in timeout, so a stalled request on a flaky mobile connection hangs
// forever — and because these reads sit in the sign-in flow (step-up factor
// list, role-enforcement policy + factor list), a stall froze the whole sign-in
// on "Signing in..." with no way out. This aborts after `ms` and rejects, so the
// callers' catch blocks fail soft/open and the login proceeds. NOT used for the
// interactive code/enroll modals (those legitimately wait on the user).
function _mfaFetch(url, opts, ms) {
  opts = opts || {};
  var ctrl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
  if (ctrl) opts.signal = ctrl.signal;
  var timer = setTimeout(function () { try { if (ctrl) ctrl.abort(); } catch (e) {} }, ms || 8000);
  return fetch(url, opts).then(
    function (r) { clearTimeout(timer); return r; },
    function (e) { clearTimeout(timer); throw e; }
  );
}

// All TOTP factors for an access token (used by setup to clean up unverified).
async function _mfaListAllFactors(token) {
  try {
    var r = await _mfaFetch(SUPABASE_URL + '/auth/v1/user', { headers: _mfaHeaders(token) }, 8000);
    if (!r.ok) return [];
    var u = await r.json();
    var fx = (u && u.factors) || [];
    return fx.filter(function (f) { return f && (f.factor_type === 'totp' || f.factor_type === 'phone'); });
  } catch (e) { return []; }
}
async function _mfaListVerifiedFactors(token) {
  var all = await _mfaListAllFactors(token);
  return all.filter(function (f) { return f.status === 'verified'; });
}

// Start a challenge for a factor -> challenge id. For a PHONE factor this is
// what triggers the SMS send; for TOTP it is instant (code comes from the app).
async function _mfaChallenge(token, factorId) {
  var cr = await fetch(SUPABASE_URL + '/auth/v1/factors/' + encodeURIComponent(factorId) + '/challenge', { method: 'POST', headers: _mfaHeaders(token) });
  var cd = await cr.json().catch(function () { return {}; });
  if (!cr.ok || !cd.id) throw new Error((cd && (cd.msg || cd.error_description || cd.error)) || 'Could not start the challenge');
  return cd.id;
}
// Verify a challenge with a 6-digit code -> new (AAL2) session, or throw.
async function _mfaVerify(token, factorId, challengeId, code) {
  var vr = await fetch(SUPABASE_URL + '/auth/v1/factors/' + encodeURIComponent(factorId) + '/verify', {
    method: 'POST', headers: _mfaHeaders(token),
    body: JSON.stringify({ challenge_id: challengeId, code: String(code || '').trim() })
  });
  var vd = await vr.json().catch(function () { return {}; });
  if (!vr.ok || !vd.access_token) throw new Error((vd && (vd.msg || vd.error_description || vd.error)) || 'That code was not valid');
  return vd;
}
// Challenge + verify in one step (TOTP: the code is already in hand from the app).
async function _mfaChallengeVerify(token, factorId, code) {
  var challengeId = await _mfaChallenge(token, factorId);
  return _mfaVerify(token, factorId, challengeId, code);
}
async function _mfaUnenroll(token, factorId) {
  try { await fetch(SUPABASE_URL + '/auth/v1/factors/' + encodeURIComponent(factorId), { method: 'DELETE', headers: _mfaHeaders(token) }); } catch (e) { /* non-fatal */ }
}

// ── Login step-up ───────────────────────────────────────────────────────────
// Called from auth-login.js right after the password grant. Returns
// { ok:true } (no factor, proceed), { ok:true, session } (stepped up to AAL2),
// or { ok:false } (user cancelled -> abort login). Listing fails soft (opt-in,
// no enforcement); the VERIFY itself is strict (success or cancel only).
async function _mfaLoginStepUp(sessionData) {
  var token = sessionData && sessionData.access_token;
  if (!token) return { ok: true };
  var factors = await _mfaListVerifiedFactors(token);
  if (!factors.length) return { ok: true };
  var newSession = await _mfaPromptCode(token, factors[0]);
  if (!newSession) return { ok: false };
  return { ok: true, session: newSession };
}
window._mfaLoginStepUp = _mfaLoginStepUp;

// Full-screen code prompt used at login. Resolves to the new session on a
// correct code, or null if the user cancels. Loops on wrong codes.
// `factor` may be a factor object { id, factor_type } or a bare id. For a PHONE
// factor the challenge is fired when the prompt OPENS (that is what sends the
// SMS), and a "Resend" button re-sends it; TOTP verifies challenge+code together.
function _mfaPromptCode(token, factor) {
  var factorId = (factor && factor.id) || factor;
  var isPhone  = !!(factor && factor.factor_type === 'phone');
  return new Promise(function (resolve) {
    var ov = document.createElement('div');
    ov.id = '_mfaCodeOverlay';
    // `.mfa-code-overlay` (shared.css) carries the fixed full-screen layout so
    // this works on the LOGIN page, which loads shared.css but not housing.css
    // (where `.modal-overlay` is defined). Keeping `.modal-overlay` too is
    // harmless on app pages. Without the self-positioning class the prompt fell
    // to the bottom of the page in normal flow -- invisible -- and sign-in hung.
    ov.className = 'modal-overlay mfa-code-overlay';
    ov.setAttribute('style', 'z-index:100000;');
    var intro = isPhone
      ? 'We just texted a 6-digit code to your phone. Enter it below.'
      : 'Enter the 6-digit code from your authenticator app.';
    ov.innerHTML =
      '<div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;width:100%;max-width:380px;padding:22px;">'
      + '<div style="font-size:16px;font-weight:700;color:var(--text);margin-bottom:4px;">Two-factor verification</div>'
      + '<div style="font-size:13px;color:var(--muted);margin-bottom:14px;line-height:1.5;">' + intro + '</div>'
      + '<input id="_mfaCodeInput" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456" style="width:100%;box-sizing:border-box;padding:12px;font-size:18px;letter-spacing:4px;text-align:center;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);"/>'
      + '<div id="_mfaCodeMsg" style="min-height:16px;font-size:12px;color:var(--danger);margin-top:8px;"></div>'
      + '<div style="display:flex;gap:8px;margin-top:12px;">'
      +   (isPhone ? '<button type="button" id="_mfaCodeResend" class="btn btn-ghost" style="flex:1;">Resend</button>' : '')
      +   '<button type="button" id="_mfaCodeCancel" class="btn btn-ghost" style="flex:1;">Cancel</button>'
      +   '<button type="button" id="_mfaCodeVerify" class="btn btn-primary" style="flex:1;">Verify</button>'
      + '</div></div>';
    document.body.appendChild(ov);
    var input = ov.querySelector('#_mfaCodeInput');
    var msg = ov.querySelector('#_mfaCodeMsg');
    var vbtn = ov.querySelector('#_mfaCodeVerify');
    var cbtn = ov.querySelector('#_mfaCodeCancel');
    var rbtn = ov.querySelector('#_mfaCodeResend');
    if (input) input.focus();
    var challengeId = null;
    function done(val) { try { ov.remove(); } catch (e) {} resolve(val); }
    async function tryVerify() {
      var code = (input && input.value || '').trim();
      if (code.length < 6) { if (msg) msg.textContent = 'Enter all 6 digits.'; return; }
      if (vbtn) { vbtn.disabled = true; vbtn.textContent = 'Verifying…'; }
      if (msg) msg.textContent = '';
      try {
        var newSession;
        if (isPhone) {
          if (!challengeId) challengeId = await _mfaChallenge(token, factorId);
          newSession = await _mfaVerify(token, factorId, challengeId, code);
        } else {
          newSession = await _mfaChallengeVerify(token, factorId, code);
        }
        done(newSession);
      } catch (e) {
        if (msg) msg.textContent = (e && e.message) || 'That code was not valid.';
        if (vbtn) { vbtn.disabled = false; vbtn.textContent = 'Verify'; }
        if (input) { input.value = ''; input.focus(); }
      }
    }
    if (vbtn) vbtn.addEventListener('click', tryVerify);
    if (cbtn) cbtn.addEventListener('click', function () { done(null); });
    if (rbtn) rbtn.addEventListener('click', async function () {
      if (msg) msg.textContent = '';
      rbtn.disabled = true; rbtn.textContent = 'Sending…';
      try { challengeId = await _mfaChallenge(token, factorId); if (msg) msg.textContent = 'New code sent.'; }
      catch (e) { if (msg) msg.textContent = (e && e.message) || 'Could not resend.'; }
      rbtn.disabled = false; rbtn.textContent = 'Resend';
    });
    if (input) input.addEventListener('keydown', function (/** @type {KeyboardEvent} */ e) { if (e.key === 'Enter') tryVerify(); });
    // For a phone factor, send the SMS as soon as the prompt opens.
    if (isPhone) { _mfaChallenge(token, factorId).then(function (id) { challengeId = id; }).catch(function (e) { if (msg) msg.textContent = (e && e.message) || 'Could not send the code.'; }); }
  });
}

// ── Enrollment / status modal (opt-in, from the avatar menu) ─────────────────
function openMfaSetup() {
  var token = (window.HOUSING_SESSION && HOUSING_SESSION.accessToken) || '';
  if (!token) { if (typeof showToast === 'function') showToast('Please sign in again before changing two-factor settings.', { type: 'error' }); return; }
  var host = document.getElementById('mfaSetupModal');
  if (!host) { host = document.createElement('div'); host.id = 'mfaSetupModal'; document.body.appendChild(host); }

  function shell(bodyHtml) {
    host.innerHTML =
      '<div class="modal-overlay" style="display:flex;z-index:1200;" onclick="if(event.target===this)_mfaCloseSetup()">'
      + '<div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;width:100%;max-width:440px;max-height:92vh;display:flex;flex-direction:column;overflow:hidden;">'
      +   '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:3px solid var(--accent);">'
      +     '<div style="font-size:16px;font-weight:700;color:var(--text);">&#128274; Two-Factor Authentication</div>'
      +     '<button type="button" onclick="_mfaCloseSetup()" class="tic-close-btn" aria-label="Close">&#10005;</button>'
      +   '</div>'
      +   '<div style="padding:18px 20px;overflow-y:auto;">' + bodyHtml + '</div>'
      + '</div></div>';
  }
  shell('<div style="color:var(--muted);font-size:13px;">Loading…</div>');

  _mfaListAllFactors(token).then(function (factors) {
    var verified = factors.filter(function (f) { return f.status === 'verified'; });
    if (verified.length) {
      var onMethod = verified[0].factor_type === 'phone' ? 'sent to you by text message' : 'from your authenticator app';
      shell(
        '<div style="display:flex;align-items:center;gap:8px;padding:10px 12px;background:var(--success-bg,var(--bg));border:1px solid var(--success,var(--border));border-radius:8px;color:var(--success,var(--text));font-size:13px;font-weight:600;margin-bottom:14px;">&#10003; Two-factor authentication is ON for your account.</div>'
        + '<div style="font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:14px;">You will be asked for a 6-digit code ' + onMethod + ' each time you sign in.</div>'
        + '<button type="button" id="_mfaTurnOff" class="btn btn-ghost" style="color:var(--danger);border-color:var(--danger);">Turn off two-factor</button>'
      );
      var off = document.getElementById('_mfaTurnOff');
      if (off) off.addEventListener('click', function () {
        off.disabled = true; off.textContent = 'Turning off…';
        var jobs = verified.map(function (f) { return _mfaUnenroll(token, f.id); });
        Promise.all(jobs).then(function () {
          if (typeof showToast === 'function') showToast('Two-factor authentication turned off.', { type: 'info' });
          openMfaSetup();
        });
      });
      return;
    }
    // Not enrolled: clean up any dangling unverified factors, then show setup.
    var stale = factors.filter(function (f) { return f.status !== 'verified'; });
    Promise.all(stale.map(function (f) { return _mfaUnenroll(token, f.id); })).then(function () {
      shell(
        '<div style="font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:14px;">Add a second step to your sign-in. Choose how you want to receive your code:</div>'
        + '<button type="button" id="_mfaStartTotp" class="btn btn-primary" style="width:100%;margin-bottom:8px;">Use an authenticator app</button>'
        + '<button type="button" id="_mfaStartPhone" class="btn btn-ghost" style="width:100%;">Use text messages (SMS)</button>'
        + '<div style="font-size:11px;color:var(--muted);line-height:1.5;margin-top:10px;">An authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password) is free and works without cell signal. Text messages require SMS to be enabled for your nation.</div>'
      );
      var startT = document.getElementById('_mfaStartTotp');
      var startP = document.getElementById('_mfaStartPhone');
      if (startT) startT.addEventListener('click', function () { _mfaBeginEnroll(token, shell); });
      if (startP) startP.addEventListener('click', function () { _mfaBeginEnrollPhone(token, shell); });
    });
  });
}
window.openMfaSetup = openMfaSetup;

function _mfaCloseSetup() { var h = document.getElementById('mfaSetupModal'); if (h) h.innerHTML = ''; }
window._mfaCloseSetup = _mfaCloseSetup;

// ── Change password (signed-in staff, from the avatar menu) ──────────────────
// The sign-in screen only offers "Forgot password" (an emailed reset link).
// This lets a signed-in user change their own password: confirm the current
// one (a password grant, used ONLY as a check — its token is discarded, so an
// MFA user's AAL2 session is kept), then PUT /auth/v1/user with the session
// token. If the project's "Secure password change" setting asks for a
// reauthentication code, GoTrue emails one and the modal asks for it.
function openChangePassword() {
  var token = (window.HOUSING_SESSION && HOUSING_SESSION.accessToken) || '';
  var email = (window.HOUSING_SESSION && HOUSING_SESSION.email) || '';
  if (!token || !email) { if (typeof showToast === 'function') showToast('Please sign in again before changing your password.', { type: 'error' }); return; }
  var host = document.getElementById('changePwModal');
  if (!host) { host = document.createElement('div'); host.id = 'changePwModal'; document.body.appendChild(host); }
  var inStyle = 'width:100%;box-sizing:border-box;padding:11px 12px;font-size:15px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);';
  var lbl = 'display:block;font-size:12px;font-weight:600;color:var(--muted);margin:12px 0 5px;';
  host.innerHTML =
    '<div class="modal-overlay" style="display:flex;z-index:1200;" onclick="if(event.target===this)_closeChangePassword()">'
    + '<div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;width:100%;max-width:420px;max-height:92vh;display:flex;flex-direction:column;overflow:hidden;">'
    +   '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:3px solid var(--accent);">'
    +     '<div style="font-size:16px;font-weight:700;color:var(--text);">&#128273; Change Password</div>'
    +     '<button type="button" onclick="_closeChangePassword()" class="tic-close-btn" aria-label="Close">&#10005;</button>'
    +   '</div>'
    +   '<form id="_cpwForm" style="padding:6px 20px 18px;overflow-y:auto;" autocomplete="on">'
    +     '<input type="email" name="username" autocomplete="username" value="' + _mfaEsc(email) + '" readonly style="display:none;"/>'
    +     '<label for="_cpwCurrent" style="' + lbl + '">Current password</label>'
    +     '<input id="_cpwCurrent" type="password" autocomplete="current-password" style="' + inStyle + '"/>'
    +     '<label for="_cpwNew" style="' + lbl + '">New password</label>'
    +     '<input id="_cpwNew" type="password" autocomplete="new-password" style="' + inStyle + '"/>'
    +     '<label for="_cpwConfirm" style="' + lbl + '">Confirm new password</label>'
    +     '<input id="_cpwConfirm" type="password" autocomplete="new-password" style="' + inStyle + '"/>'
    +     '<div id="_cpwNonceWrap" style="display:none;">'
    +       '<label for="_cpwNonce" style="' + lbl + '">Verification code (sent to your email)</label>'
    +       '<input id="_cpwNonce" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="10" style="' + inStyle + 'letter-spacing:3px;"/>'
    +     '</div>'
    +     '<div style="font-size:12px;color:var(--muted);margin-top:8px;line-height:1.5;">At least 8 characters. Use something you don&#8217;t use on other sites.</div>'
    +     '<div id="_cpwMsg" style="min-height:16px;font-size:13px;color:var(--danger);margin-top:10px;"></div>'
    +     '<div style="display:flex;gap:8px;margin-top:12px;justify-content:flex-end;">'
    +       '<button type="button" class="btn btn-ghost" onclick="_closeChangePassword()">Cancel</button>'
    +       '<button type="submit" id="_cpwSave" class="btn btn-primary">Change password</button>'
    +     '</div>'
    +   '</form>'
    + '</div></div>';
  var form = document.getElementById('_cpwForm');
  var cur = document.getElementById('_cpwCurrent');
  if (cur) setTimeout(function () { try { cur.focus(); } catch (e) {} }, 50);
  if (form) form.addEventListener('submit', function (e) { e.preventDefault(); _submitChangePassword(); });
}
window.openChangePassword = openChangePassword;

function _closeChangePassword() { var h = document.getElementById('changePwModal'); if (h) h.innerHTML = ''; }
window._closeChangePassword = _closeChangePassword;

async function _submitChangePassword() {
  var token = (window.HOUSING_SESSION && HOUSING_SESSION.accessToken) || '';
  var email = (window.HOUSING_SESSION && HOUSING_SESSION.email) || '';
  var val = function (id) { var el = /** @type {HTMLInputElement|null} */ (document.getElementById(id)); return el ? el.value : ''; };
  var msg = document.getElementById('_cpwMsg');
  var btn = /** @type {HTMLButtonElement|null} */ (document.getElementById('_cpwSave'));
  var nonceWrap = document.getElementById('_cpwNonceWrap');
  function say(t, ok) { if (msg) { msg.textContent = t; msg.style.color = ok ? 'var(--muted)' : 'var(--danger)'; } }
  function busy(on) { if (btn) { btn.disabled = on; btn.textContent = on ? 'Saving…' : 'Change password'; } }
  var current = val('_cpwCurrent'), pw1 = val('_cpwNew'), pw2 = val('_cpwConfirm');
  var nonce = (val('_cpwNonce') || '').trim();
  var needNonce = !!(nonceWrap && nonceWrap.style.display !== 'none');
  if (!current) { say('Enter your current password.'); return; }
  if (pw1.length < 8) { say('New password must be at least 8 characters.'); return; }
  if (pw1 !== pw2) { say('The new passwords do not match.'); return; }
  if (pw1 === current) { say('The new password must be different from the current one.'); return; }
  if (needNonce && !nonce) { say('Enter the verification code we emailed you.'); return; }
  busy(true); say('');
  try {
    // 1. Confirm the current password. The returned session is discarded.
    var chk = await fetch(SUPABASE_URL + '/auth/v1/token?grant_type=password', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'apikey': SUPABASE_ANON },
      body: JSON.stringify({ email: email, password: current })
    });
    if (!chk.ok) { busy(false); say(chk.status === 429 ? 'Too many attempts. Wait a minute and try again.' : 'Your current password is not correct. (Forgot it? Sign out and use \u201cForgot password\u201d on the sign-in screen.)'); return; }
    // 2. Set the new password on the live session.
    var body = { password: pw1 };
    if (nonce) body.nonce = nonce;
    var r = await fetch(SUPABASE_URL + '/auth/v1/user', { method: 'PUT', headers: _mfaHeaders(token), body: JSON.stringify(body) });
    var d = await r.json().catch(function () { return {}; });
    if (!r.ok) {
      var code = String(d.error_code || d.code || ''), text = String(d.msg || d.message || d.error_description || '');
      if (code === 'reauthentication_needed' || /reauthenticat/i.test(text)) {
        await fetch(SUPABASE_URL + '/auth/v1/reauthenticate', { method: 'GET', headers: _mfaHeaders(token) }).catch(function () {});
        if (nonceWrap) nonceWrap.style.display = '';
        var n = document.getElementById('_cpwNonce'); if (n) n.focus();
        busy(false); say('For your security we emailed you a verification code. Enter it above, then press Change password again.', true);
        return;
      }
      if (code === 'same_password') { busy(false); say('The new password must be different from the current one.'); return; }
      if (code === 'weak_password') { busy(false); say(text || 'That password is too weak. Try a longer one.'); return; }
      if (code === 'insufficient_aal') { busy(false); say('Please sign out and sign in again with your two-factor code, then try again.'); return; }
      throw new Error(text || ('HTTP ' + r.status));
    }
    try { if (typeof auditEntry === 'function') auditEntry('STAFF', 'password_changed', 'Changed own password', email); } catch (e) {}
    _closeChangePassword();
    if (typeof showToast === 'function') showToast('Your password has been changed. Use the new one next time you sign in.', { type: 'info' });
  } catch (e) {
    busy(false);
    say('Could not change your password. ' + ((e && e.message) || 'Check your connection and try again.'));
  }
}
window._submitChangePassword = _submitChangePassword;

// ── My mobile number (signed-in staff, from the avatar menu) ─────────────────
// The database lets only the ED tier write staff rows, so a person's OWN mobile
// is saved by the staff-text-code Edge Function after they enter their current
// password and a code texted to the new number. It is used for text alerts (if
// turned on) and for "Text me a code" on the sign-in screen.
async function _myMobileCall(payload) {
  var token = (window.HOUSING_SESSION && HOUSING_SESSION.accessToken) || '';
  var r = await fetch(SUPABASE_URL + '/functions/v1/staff-text-code', { method: 'POST', headers: _mfaHeaders(token), body: JSON.stringify(payload) });
  var d = await r.json().catch(function () { return {}; });
  if (!r.ok || d.ok !== true) throw new Error(d.error || 'Could not reach the server. Please try again.');
  return d;
}
function _closeMyMobile() { var h = document.getElementById('myMobileModal'); if (h) h.innerHTML = ''; }
window._closeMyMobile = _closeMyMobile;
async function openMyMobile() {
  var email = (window.HOUSING_SESSION && HOUSING_SESSION.email) || '';
  if (!email || !HOUSING_SESSION.accessToken) { if (typeof showToast === 'function') showToast('Please sign in again first.', { type: 'error' }); return; }
  var me = null;
  try {
    var r = await fetch(SUPABASE_URL + '/rest/v1/staff?select=sms_number,sms_opt_in&email=ilike.' + encodeURIComponent(email.replace(/[\\%_]/g, '\\$&')) + '&limit=1', { headers: _mfaHeaders(HOUSING_SESSION.accessToken) });
    var rows = r.ok ? await r.json() : [];
    me = rows && rows[0];
  } catch (e) { me = null; }
  if (!me) { if (typeof showToast === 'function') showToast('Could not load your mobile number. Check your connection and try again.', { type: 'error' }); return; }

  var host = document.getElementById('myMobileModal');
  if (!host) { host = document.createElement('div'); host.id = 'myMobileModal'; document.body.appendChild(host); }
  var inStyle = 'width:100%;box-sizing:border-box;padding:11px 12px;font-size:16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);';
  var lbl = 'display:block;font-size:12px;font-weight:600;color:var(--muted);margin:12px 0 5px;';
  var check = function (id, on) {
    return '<label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;color:var(--text);margin-top:14px;line-height:1.5;cursor:pointer;">'
      + '<input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + ' style="width:16px;height:16px;min-width:16px;margin:2px 0 0;"/>'
      + '<span>Also text me work alerts. Reply STOP to any text to opt out.</span></label>';
  };
  host.innerHTML =
    '<div class="modal-overlay" style="display:flex;z-index:1200;">'
    + '<div role="dialog" aria-modal="true" aria-label="My Mobile Number" style="background:var(--surface);border:1px solid var(--border);border-radius:14px;width:100%;max-width:420px;max-height:92vh;display:flex;flex-direction:column;overflow:hidden;">'
    +   '<div style="display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:3px solid var(--accent);">'
    +     '<div style="font-size:16px;font-weight:700;color:var(--text);">&#128241; My Mobile Number</div>'
    +     '<button type="button" onclick="_closeMyMobile()" class="tic-close-btn" aria-label="Close">&#10005;</button>'
    +   '</div>'
    +   '<div style="padding:14px 20px 18px;overflow-y:auto;">'
    +     '<div style="font-size:13px;color:var(--muted);line-height:1.55;">With a mobile on file, you can reset a forgotten password with a texted code. Use your own phone, not a shared one.</div>'
    +     (me.sms_number
          ? '<div id="_mmOnFile" style="margin-top:14px;padding:11px 13px;border:1px solid var(--border);border-radius:10px;background:var(--bg);">'
            + '<div style="font-size:12px;color:var(--muted);">On file</div><div style="font-size:15px;font-weight:700;color:var(--text);">' + _mfaEsc(me.sms_number) + '</div>'
            + check('_mmAlerts', me.sms_opt_in === true)
            + '<button type="button" id="_mmRemove" class="btn btn-danger-ghost btn-sm" style="margin-top:12px;">Remove this number</button></div>'
          : '')
    +     '<form id="_mmStart" autocomplete="on">'
    +       '<input type="email" name="username" autocomplete="username" value="' + _mfaEsc(email) + '" readonly style="display:none;"/>'
    +       '<label for="_mmPhone" style="' + lbl + '">' + (me.sms_number ? 'Change to a different mobile' : 'Mobile number') + '</label>'
    +       '<input id="_mmPhone" type="tel" autocomplete="tel" inputmode="tel" placeholder="(705) 555-1234" style="' + inStyle + '"/>'
    +       '<label for="_mmPw" style="' + lbl + '">Your current password</label>'
    +       '<input id="_mmPw" type="password" autocomplete="current-password" style="' + inStyle + '"/>'
    +       '<button type="submit" id="_mmSend" class="btn btn-primary" style="width:100%;justify-content:center;margin-top:14px;">Text me a code</button>'
    +     '</form>'
    +     '<form id="_mmVerify" style="display:none;">'
    +       '<label for="_mmCode" style="' + lbl + '" id="_mmCodeLbl">Enter the 6-digit code</label>'
    +       '<input id="_mmCode" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123456" style="' + inStyle + 'letter-spacing:3px;"/>'
    +       check('_mmOpt', me.sms_opt_in === true)
    +       '<div style="display:flex;gap:8px;margin-top:14px;">'
    +         '<button type="button" id="_mmBack" class="btn btn-ghost" style="flex:1;justify-content:center;">Back</button>'
    +         '<button type="submit" id="_mmSave" class="btn btn-primary" style="flex:1;justify-content:center;">Save number</button>'
    +       '</div>'
    +     '</form>'
    +     '<div id="_mmMsg" role="status" style="min-height:16px;font-size:13px;color:var(--danger);margin-top:10px;"></div>'
    +   '</div>'
    + '</div></div>';

  var input = function (id) { return /** @type {HTMLInputElement|null} */ (document.getElementById(id)); };
  var val   = function (id) { var el = input(id); return el ? el.value : ''; };
  function say(t) { var m = document.getElementById('_mmMsg'); if (m) m.textContent = t || ''; }
  function show(id, on) { var el = document.getElementById(id); if (el) el.style.display = on ? '' : 'none'; }
  // Run one server call with its control disabled; errors show in the dialog.
  async function run(id, payload, ok) {
    var el = /** @type {HTMLButtonElement|HTMLInputElement|null} */ (document.getElementById(id));
    if (el) el.disabled = true;
    say('');
    var done = false;
    try { await _myMobileCall(payload); done = true; }
    catch (e) { say((e && e.message) || 'Could not save. Please try again.'); }
    if (el) el.disabled = false;
    if (done && ok) ok();
    return done;
  }
  function finished(text) {
    _closeMyMobile();
    if (typeof showToast === 'function') showToast(text, { type: 'info' });
  }

  var start = document.getElementById('_mmStart'), verify = document.getElementById('_mmVerify');
  if (start) start.addEventListener('submit', function (e) {
    e.preventDefault();
    var phone = (typeof window._toE164 === 'function') ? window._toE164(val('_mmPhone')) : '';
    if (!phone) { say('Enter a valid mobile number.'); return; }
    if (!val('_mmPw')) { say('Enter your current password.'); return; }
    run('_mmSend', { action: 'mobile_start', phone: phone, password: val('_mmPw') }, function () {
      var pw = input('_mmPw'); if (pw) pw.value = '';
      var l = document.getElementById('_mmCodeLbl'); if (l) l.textContent = 'Enter the 6-digit code we texted to ' + phone;
      show('_mmStart', false); show('_mmOnFile', false); show('_mmVerify', true);
      var c = input('_mmCode'); if (c) { c.value = ''; c.focus(); }
    });
  });
  if (verify) verify.addEventListener('submit', function (e) {
    e.preventDefault();
    var code = val('_mmCode').replace(/\D/g, ''), opt = input('_mmOpt');
    if (code.length !== 6) { say('Enter all 6 digits.'); return; }
    run('_mmSave', { action: 'mobile_verify', code: code, opt_in: !!(opt && opt.checked) }, function () { finished('Your mobile number is confirmed and saved.'); });
  });
  var back = document.getElementById('_mmBack');
  if (back) back.addEventListener('click', function () { say(''); show('_mmVerify', false); show('_mmOnFile', true); show('_mmStart', true); });
  var alerts = input('_mmAlerts');
  if (alerts) alerts.addEventListener('change', async function () {
    var on = alerts.checked;
    if (await run('_mmAlerts', { action: 'mobile_alerts', opt_in: on })) { if (typeof showToast === 'function') showToast('Text alerts are ' + (on ? 'on.' : 'off.'), { type: 'info' }); }
    else alerts.checked = !on;
  });
  var rm = document.getElementById('_mmRemove');
  if (rm) rm.addEventListener('click', function () {
    // Two taps: some installed-app webviews suppress window.confirm.
    if (rm.getAttribute('data-armed') !== '1') { rm.setAttribute('data-armed', '1'); rm.textContent = 'Tap again to remove it'; return; }
    run('_mmRemove', { action: 'mobile_remove' }, function () { finished('Your mobile number was removed.'); });
  });
}
window.openMyMobile = openMyMobile;

function _mfaBeginEnroll(token, shell, onDone, onCancel) {
  shell('<div style="color:var(--muted);font-size:13px;">Generating your code…</div>');
  var friendly = (window.HOUSING_SESSION && HOUSING_SESSION.email) || ('Staff-' + Date.now());
  fetch(SUPABASE_URL + '/auth/v1/factors', {
    method: 'POST', headers: _mfaHeaders(token),
    body: JSON.stringify({ factor_type: 'totp', friendly_name: friendly })
  }).then(function (r) { return r.json().catch(function () { return {}; }).then(function (d) { return { ok: r.ok, d: d }; }); })
    .then(function (res) {
      if (!res.ok || !res.d || !res.d.id || !res.d.totp) {
        var em = (res.d && (res.d.msg || res.d.error_description || res.d.error)) || 'Could not start enrollment. Make sure MFA is enabled for this nation.';
        shell('<div style="color:var(--danger);font-size:13px;">' + _mfaEsc(em) + '</div>');
        return;
      }
      var factorId = res.d.id, totp = res.d.totp || {};
      var qr = String(totp.qr_code || '');
      var qrHtml = qr.indexOf('data:') === 0
        ? '<img src="' + _mfaEsc(qr) + '" alt="QR code" style="width:180px;height:180px;background:var(--white,#fff);border-radius:8px;padding:6px;"/>'
        : (qr.indexOf('<svg') !== -1
            ? '<div style="width:180px;height:180px;background:var(--white,#fff);border-radius:8px;padding:6px;box-sizing:border-box;">' + qr + '</div>'
            : '');
      shell(
        '<div style="font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:12px;">Scan this with your authenticator app, then enter the 6-digit code it shows.</div>'
        + '<div style="display:flex;justify-content:center;margin-bottom:10px;">' + qrHtml + '</div>'
        + (totp.secret ? '<div style="font-size:11px;color:var(--muted);text-align:center;margin-bottom:14px;">Or enter this key manually:<br><code style="font-size:12px;color:var(--text);word-break:break-all;">' + _mfaEsc(totp.secret) + '</code></div>' : '')
        + '<input id="_mfaEnrollCode" type="text" inputmode="numeric" maxlength="6" placeholder="123456" style="width:100%;box-sizing:border-box;padding:12px;font-size:18px;letter-spacing:4px;text-align:center;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);"/>'
        + '<div id="_mfaEnrollMsg" style="min-height:16px;font-size:12px;color:var(--danger);margin-top:8px;"></div>'
        + '<div style="display:flex;gap:8px;margin-top:12px;">'
        +   '<button type="button" id="_mfaEnrollCancel" class="btn btn-ghost" style="flex:1;">Cancel</button>'
        +   '<button type="button" id="_mfaEnrollVerify" class="btn btn-primary" style="flex:1;">Verify &amp; turn on</button>'
        + '</div>'
      );
      var inp = document.getElementById('_mfaEnrollCode');
      var msg = document.getElementById('_mfaEnrollMsg');
      var vb = document.getElementById('_mfaEnrollVerify');
      var cb = document.getElementById('_mfaEnrollCancel');
      if (inp) inp.focus();
      async function verify() {
        var code = (inp && inp.value || '').trim();
        if (code.length < 6) { if (msg) msg.textContent = 'Enter all 6 digits.'; return; }
        if (vb) { vb.disabled = true; vb.textContent = 'Verifying…'; }
        if (msg) msg.textContent = '';
        try {
          var newSession = await _mfaChallengeVerify(token, factorId, code);
          // Apply the fresh AAL2 session so the current tab is now fully signed in.
          if (typeof _applyTokenPayload === 'function' && newSession && newSession.access_token) _applyTokenPayload(newSession);
          if (typeof showToast === 'function') showToast('Two-factor authentication is on.', { type: 'info' });
          if (typeof onDone === 'function') onDone(newSession); else openMfaSetup();
        } catch (e) {
          if (msg) msg.textContent = (e && e.message) || 'That code was not valid.';
          if (vb) { vb.disabled = false; vb.textContent = 'Verify & turn on'; }
          if (inp) { inp.value = ''; inp.focus(); }
        }
      }
      if (vb) vb.addEventListener('click', verify);
      if (cb) cb.addEventListener('click', function () { _mfaUnenroll(token, factorId).then(typeof onCancel === 'function' ? onCancel : openMfaSetup); });
      if (inp) inp.addEventListener('keydown', function (/** @type {KeyboardEvent} */ e) { if (e.key === 'Enter') verify(); });
    })
    .catch(function (e) { shell('<div style="color:var(--danger);font-size:13px;">Enrollment failed: ' + _mfaEsc(e && e.message) + '</div>'); });
}

// Text-message (SMS) enrollment. Needs the Phone sign-in provider + an SMS
// provider configured in the nation's Supabase project; otherwise the enroll
// call errors and the message says so. Flow: enroll phone factor -> challenge
// (sends the SMS) -> verify the texted code -> factor becomes verified.
function _mfaBeginEnrollPhone(token, shell, onDone, onCancel) {
  shell(
    '<div style="font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:12px;">Enter your mobile number in full international format, then we will text you a code to confirm it.</div>'
    + '<input id="_mfaPhoneInput" type="tel" inputmode="tel" autocomplete="tel" placeholder="+1 705 555 1234" style="width:100%;box-sizing:border-box;padding:12px;font-size:16px;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);"/>'
    + '<div id="_mfaPhoneMsg" style="min-height:16px;font-size:12px;color:var(--danger);margin-top:8px;"></div>'
    + '<div style="display:flex;gap:8px;margin-top:12px;">'
    +   '<button type="button" id="_mfaPhoneCancel" class="btn btn-ghost" style="flex:1;">Cancel</button>'
    +   '<button type="button" id="_mfaPhoneSend" class="btn btn-primary" style="flex:1;">Text me a code</button>'
    + '</div>'
  );
  var inp = document.getElementById('_mfaPhoneInput');
  var msg = document.getElementById('_mfaPhoneMsg');
  var sb = document.getElementById('_mfaPhoneSend');
  var cb = document.getElementById('_mfaPhoneCancel');
  if (inp) inp.focus();
  if (cb) cb.addEventListener('click', function () { (typeof onCancel === 'function' ? onCancel : openMfaSetup)(); });
  async function send() {
    var phone = (inp && inp.value || '').replace(/[^\d+]/g, '');
    if (phone.length < 8) { if (msg) msg.textContent = 'Enter your full mobile number, including the country code.'; return; }
    if (sb) { sb.disabled = true; sb.textContent = 'Sending…'; }
    if (msg) msg.textContent = '';
    try {
      var er = await fetch(SUPABASE_URL + '/auth/v1/factors', {
        method: 'POST', headers: _mfaHeaders(token),
        body: JSON.stringify({ factor_type: 'phone', phone: phone, friendly_name: (window.HOUSING_SESSION && HOUSING_SESSION.email) || phone })
      });
      var ed = await er.json().catch(function () { return {}; });
      if (!er.ok || !ed.id) throw new Error((ed && (ed.msg || ed.error_description || ed.error)) || 'Could not start enrollment. Make sure text-message two-factor is enabled for your nation.');
      var factorId = ed.id;
      var challengeId = await _mfaChallenge(token, factorId);   // triggers the SMS
      _mfaEnrollPhoneVerifyStep(token, shell, factorId, challengeId, phone, onDone, onCancel);
    } catch (e) {
      if (msg) msg.textContent = (e && e.message) || 'Could not send the code.';
      if (sb) { sb.disabled = false; sb.textContent = 'Text me a code'; }
    }
  }
  if (sb) sb.addEventListener('click', send);
  if (inp) inp.addEventListener('keydown', function (/** @type {KeyboardEvent} */ e) { if (e.key === 'Enter') send(); });
}

function _mfaEnrollPhoneVerifyStep(token, shell, factorId, challengeId, phone, onDone, onCancel) {
  shell(
    '<div style="font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:12px;">Enter the 6-digit code we texted to ' + _mfaEsc(phone) + '.</div>'
    + '<input id="_mfaPEnrollCode" type="text" inputmode="numeric" maxlength="6" placeholder="123456" style="width:100%;box-sizing:border-box;padding:12px;font-size:18px;letter-spacing:4px;text-align:center;border:1px solid var(--border);border-radius:8px;background:var(--bg);color:var(--text);"/>'
    + '<div id="_mfaPEnrollMsg" style="min-height:16px;font-size:12px;color:var(--danger);margin-top:8px;"></div>'
    + '<div style="display:flex;gap:8px;margin-top:12px;">'
    +   '<button type="button" id="_mfaPEnrollCancel" class="btn btn-ghost" style="flex:1;">Cancel</button>'
    +   '<button type="button" id="_mfaPEnrollVerify" class="btn btn-primary" style="flex:1;">Verify &amp; turn on</button>'
    + '</div>'
  );
  var inp = document.getElementById('_mfaPEnrollCode');
  var msg = document.getElementById('_mfaPEnrollMsg');
  var vb = document.getElementById('_mfaPEnrollVerify');
  var cb = document.getElementById('_mfaPEnrollCancel');
  if (inp) inp.focus();
  if (cb) cb.addEventListener('click', function () { _mfaUnenroll(token, factorId).then(typeof onCancel === 'function' ? onCancel : openMfaSetup); });
  async function verify() {
    var code = (inp && inp.value || '').trim();
    if (code.length < 6) { if (msg) msg.textContent = 'Enter all 6 digits.'; return; }
    if (vb) { vb.disabled = true; vb.textContent = 'Verifying…'; }
    if (msg) msg.textContent = '';
    try {
      var newSession = await _mfaVerify(token, factorId, challengeId, code);
      if (typeof _applyTokenPayload === 'function' && newSession && newSession.access_token) _applyTokenPayload(newSession);
      if (typeof showToast === 'function') showToast('Two-factor authentication is on.', { type: 'info' });
      if (typeof onDone === 'function') onDone(newSession); else openMfaSetup();
    } catch (e) {
      if (msg) msg.textContent = (e && e.message) || 'That code was not valid.';
      if (vb) { vb.disabled = false; vb.textContent = 'Verify & turn on'; }
      if (inp) { inp.value = ''; inp.focus(); }
    }
  }
  if (vb) vb.addEventListener('click', verify);
  if (inp) inp.addEventListener('keydown', function (/** @type {KeyboardEvent} */ e) { if (e.key === 'Enter') verify(); });
}

// -- Login enforcement (Stage 4) ----------------------------------------------
// After the role is known at sign-in, require the role's configured 2FA method
// if the staff member has not already satisfied it. Policy lives in
// housing_settings key 'mfa_policy' ({ role: 'none'|'any'|'totp'|'sms' }); a role
// defaults to 'none' (not required), so NOTHING is enforced until the ED sets it.
// Returns { ok:true } (nothing to do / already satisfied / just enrolled) with an
// optional AAL2 `session`, or { ok:false } if the user cancels (abort sign-in).
// Fail-open on any policy-read error so a glitch never locks everyone out.
async function _mfaEnforceEnrollment(token, role) {
  if (!token || !role) return { ok: true };
  var required = 'none';
  try {
    var r = await _mfaFetch(SUPABASE_URL + '/rest/v1/housing_settings?key=eq.mfa_policy&select=value', { headers: _mfaHeaders(token) }, 8000);
    if (!r.ok) return { ok: true };
    var rows = await r.json().catch(function () { return []; });
    var pol = (rows && rows[0] && rows[0].value) || {};
    required = pol[role] || 'none';
    // A custom position (staff.position) with its own requirement overrides
    // its base role's. Unset / 'inherit' = follow the base role.
    var _pos = (window.HOUSING_SESSION && HOUSING_SESSION.position) || '';
    if (_pos && pol[_pos] && pol[_pos] !== 'inherit') required = pol[_pos];
  } catch (e) { return { ok: true }; }
  if (required === 'none') return { ok: true };

  // Read the user's verified factors — but if we CANNOT read them (network
  // error/timeout), fail OPEN: let the user in rather than freezing sign-in, or
  // wrongly forcing re-enrollment on someone who is in fact already enrolled.
  var factors;
  try {
    var ur = await _mfaFetch(SUPABASE_URL + '/auth/v1/user', { headers: _mfaHeaders(token) }, 8000);
    if (!ur.ok) return { ok: true };
    var udata = await ur.json();
    factors = ((udata && udata.factors) || []).filter(function (f) {
      return f && (f.factor_type === 'totp' || f.factor_type === 'phone') && f.status === 'verified';
    });
  } catch (e) { return { ok: true }; }
  var hasTotp  = factors.some(function (f) { return f.factor_type === 'totp'; });
  var hasPhone = factors.some(function (f) { return f.factor_type === 'phone'; });
  var satisfied = (required === 'any')  ? (hasTotp || hasPhone)
                : (required === 'totp') ? hasTotp
                : (required === 'sms')  ? hasPhone
                : true;
  if (satisfied) return { ok: true };   // already enrolled; the step-up already ran

  return _mfaForceEnrollModal(token, required);
}
window._mfaEnforceEnrollment = _mfaEnforceEnrollment;

// Blocking, self-positioning enrollment modal shown at sign-in when the role
// requires a method the user has not set up. Resolves { ok:true, session } once
// they enroll (AAL2), or { ok:false } if they cancel. Uses `.mfa-code-overlay`
// so it works on the login page (which does not load housing.css).
function _mfaForceEnrollModal(token, method) {
  return new Promise(function (resolve) {
    var ov = document.createElement('div');
    ov.id = '_mfaForceOverlay';
    ov.className = 'modal-overlay mfa-code-overlay';
    ov.setAttribute('style', 'z-index:100000;');
    ov.innerHTML =
      '<div style="background:var(--surface);border:1px solid var(--border);border-radius:14px;width:100%;max-width:440px;max-height:92vh;overflow:auto;padding:22px;">'
      + '<div style="font-size:16px;font-weight:700;color:var(--text);margin-bottom:6px;">&#128274; Two-factor authentication required</div>'
      + '<div id="_mfaForceBody"></div></div>';
    document.body.appendChild(ov);
    var card = ov.querySelector('#_mfaForceBody');
    function shell(html) { if (card) card.innerHTML = html; }
    function onDone(session) { try { ov.remove(); } catch (e) {} resolve({ ok: true, session: session }); }
    function onCancel() { try { ov.remove(); } catch (e) {} resolve({ ok: false }); }
    var intro = 'Your role requires two-factor authentication to sign in. Set it up now to continue.';
    if (method === 'totp') {
      shell('<div style="font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:12px;">' + intro + '</div>');
      _mfaBeginEnroll(token, shell, onDone, onCancel);
    } else if (method === 'sms') {
      shell('<div style="font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:12px;">' + intro + '</div>');
      _mfaBeginEnrollPhone(token, shell, onDone, onCancel);
    } else {
      shell(
        '<div style="font-size:13px;color:var(--muted);line-height:1.5;margin-bottom:14px;">' + intro + ' Choose how you want to receive your code:</div>'
        + '<button type="button" id="_mfaForceTotp" class="btn btn-primary" style="width:100%;margin-bottom:8px;">Use an authenticator app</button>'
        + '<button type="button" id="_mfaForcePhone" class="btn btn-ghost" style="width:100%;margin-bottom:8px;">Use text messages (SMS)</button>'
        + '<button type="button" id="_mfaForceCancel" class="btn btn-ghost" style="width:100%;color:var(--danger);border-color:var(--danger);">Cancel sign-in</button>'
      );
      var bt = card.querySelector('#_mfaForceTotp');
      var bp = card.querySelector('#_mfaForcePhone');
      var bc = card.querySelector('#_mfaForceCancel');
      if (bt) bt.addEventListener('click', function () { shell('<div style="color:var(--muted);font-size:13px;">Preparing your code&hellip;</div>'); _mfaBeginEnroll(token, shell, onDone, onCancel); });
      if (bp) bp.addEventListener('click', function () { shell(''); _mfaBeginEnrollPhone(token, shell, onDone, onCancel); });
      if (bc) bc.addEventListener('click', onCancel);
    }
  });
}
