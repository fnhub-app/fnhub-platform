// @ts-check
/* ═══════════════════════════════════════════════════════════════════════
   shared.js — CLFN Housing Suite shared factories
   ───────────────────────────────────────────────────────────────────────
   Loaded by: finance.html, housing.html, renos.html, index.html
   Exposes:  window.CLFN_PERMS, window.SigWidget, window.DocLibrary,
             window.SbStorage (and bare sb* aliases)

   IMPORTANT: Pure browser script. No ES modules, no imports, no build
   step — matches the suite's "vanilla JS with direct fetch calls"
   architectural constraint. Reads NO globals; everything is passed in
   via opts to keep these factories dependency-free and testable.

   CSS classes live in shared.css under the .sigw-* and .doclib-*
   namespaces; see the shared.css file for the full list.
   ═══════════════════════════════════════════════════════════════════════ */

// ═══════════════════════════════════════════════════════════════════════
// _printThemeStyles — emit current theme tokens as a <style>:root{...}</style>
// block for print/preview documents opened via window.open(). Those documents
// don't inherit the parent's CSS variables, so we read computed values once
// and inject them so the same var(--*) tokens resolve correctly in the
// detached print HTML.
// ═══════════════════════════════════════════════════════════════════════
window._printThemeStyles = function() {
  var s = getComputedStyle(document.documentElement);
  var keys = ['--yellow','--dark','--dark2','--text','--muted','--border',
              '--surface','--bg','--success','--success-bg','--success-border',
              '--danger','--danger-bg','--danger-border',
              '--info-blue','--info-blue-bg',
              '--warn-amber','--warn-amber-bg','--warn-amber-border'];
  return ':root{' + keys.map(function(k){
    return k + ':' + s.getPropertyValue(k).trim() + ';';
  }).join('') + '}';
};

// ═══════════════════════════════════════════════════════════════════════
// _applyTheme — apply a saved brand theme to the live document.
// Theme shape: { yellow: '#...', dark: '#...', text: '#...', logo: 'data:image/...' }
// Any field may be missing/empty — that token then keeps its CSS default.
// Logo data URL is applied to all <img class="hlogo"> + #login-logo elements.
// ═══════════════════════════════════════════════════════════════════════
window.THEME_KEYS = ['yellow','action','dark','text','bg','surface','border','muted','sans','serif','radius'];
// Platform default palette = Nation Pathways brand (Spruce). A nation overrides
// the accent (and the header ink derives from it) via the admin portal; a
// nation with no override inherits this palette. Keep in sync with :root in
// shared.css.
window.THEME_DEFAULTS = { yellow:'#9A4A1F', action:'#FFFFFF', tint:'#F3E4D8', dark:'#26221C', text:'#26221C',
                          bg:'#FAF7F2', surface:'#FFFDF9', border:'#D8CFC0', muted:'#57503F',
                          sans:'DM Sans', serif:'DM Serif Display', radius:'10px' };

// Font definitions — maps font name → { css: full font-family stack, google: needs Google Fonts }
window.FONT_DEFS = {
  'DM Sans':          { css:"'DM Sans', sans-serif",                       google:false },
  'Inter':            { css:"'Inter', sans-serif",                         google:true  },
  'Roboto':           { css:"'Roboto', sans-serif",                        google:true  },
  'Open Sans':        { css:"'Open Sans', sans-serif",                     google:true  },
  'Nunito':           { css:"'Nunito', sans-serif",                        google:true  },
  'Source Sans 3':    { css:"'Source Sans 3', sans-serif",                 google:true  },
  'System Default':   { css:"system-ui, -apple-system, sans-serif",        google:false },
  'DM Serif Display': { css:"'DM Serif Display', serif",                   google:false },
  'Playfair Display': { css:"'Playfair Display', serif",                   google:true  },
  'Lora':             { css:"'Lora', serif",                               google:true  },
  'Merriweather':     { css:"'Merriweather', serif",                       google:true  },
  'Georgia':          { css:"Georgia, serif",                              google:false },
};

// Load a Google Font dynamically — idempotent, no-op if already loaded.
window._loadGoogleFont = function(name) {
  if (!name) return;
  // Self-hosted fonts (FONT_DEFS google:false, incl. the default DM faces) never
  // reach Google -- they are served from the nation's own origin via @font-face.
  if (window.FONT_DEFS && window.FONT_DEFS[name] && window.FONT_DEFS[name].google === false) return;
  var id = 'gfont-' + name.replace(/\s+/g, '-').toLowerCase();
  if (document.getElementById(id)) return;
  var link = document.createElement('link');
  link.id   = id;
  link.rel  = 'stylesheet';
  link.href = 'https://fonts.googleapis.com/css2?family=' + encodeURIComponent(name) + ':wght@300;400;500;600;700&display=swap';
  document.head.appendChild(link);
};

// ═══════════════════════════════════════════════════════════════════════
// showAlert — centered branded notification with a single OK button.
// Same visual language as showConfirm but for one-way information.
//
//   showAlert({
//     title:   'Renovation request saved',
//     message: 'Your scope of work has been recorded.',
//     okText:  'Continue'                // optional, default 'OK'
//   }).then(function(){ window.location.href = 'renos.html?view=approvals'; });
//
// The promise resolves when the user dismisses (OK / × / overlay click).
// ═══════════════════════════════════════════════════════════════════════
window.showAlert = function(opts) {
  // A plain string is shown as the message (escaped) instead of a blank dialog.
  if (typeof opts === 'string') {
    opts = { message: opts.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/\n/g,'<br>') };
  }
  opts = opts || {};
  return new Promise(function(resolve){
    var ov = document.createElement('div');
    ov.className = 'modal-overlay modal-overlay-centered modal-z-1100 is-open';
    ov.innerHTML =
      '<div class="modal-body modal-body-sm">' +
        '<div class="dlg-hdr">' +
          '<div class="dlg-hdr-title">' + (opts.title || 'Notice') + '</div>' +
          '<button type="button" class="dlg-x" data-al-close>&times;</button>' +
        '</div>' +
        '<div class="modal-body-stack">' +
          '<p class="txt-help m-0">' + (opts.message || '') + '</p>' +
        '</div>' +
        '<div class="modal-footer">' +
          '<button type="button" class="btn btn-primary" data-al-close>' + (opts.okText || 'OK') + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    function close(){ if (ov.parentNode) ov.parentNode.removeChild(ov); resolve(undefined); }
    ov.querySelectorAll('[data-al-close]').forEach(function(b){ b.onclick = close; });
    ov.addEventListener('click', function(e){ if (e.target === ov) close(); });
  });
};

// Mix two hex colours by fraction t (0 = a, 1 = b). Returns #rrggbb, or null
// for an unparseable input so callers can fall back to the stock palette.
window._mixHex = function(a, b, t){
  function parse(h){
    h = String(h||'').trim().replace('#','');
    if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
    if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
    var n = parseInt(h,16); return [(n>>16)&255,(n>>8)&255,n&255];
  }
  var ca = parse(a), cb = parse(b); if (!ca || !cb) return null;
  var out = ca.map(function(v,i){ return Math.round(v + (cb[i]-v)*t); });
  return '#' + out.map(function(x){ return ('0'+Math.max(0,Math.min(255,x)).toString(16)).slice(-2); }).join('');
};
// Parse a hex colour to an "r, g, b" string for rgba() var interpolation, or
// null if unparseable.
window._hexToRgbStr = function(hex){
  var h = String(hex||'').trim().replace('#','');
  if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  var n = parseInt(h,16); return ((n>>16)&255)+', '+((n>>8)&255)+', '+(n&255);
};
// Deep brand-tinted "ink" — the accent colour mixed heavily toward black. Used
// for the app header / modal headers / print banners so they carry the nation's
// brand hue while staying dark enough for white text on any brand colour.
window._brandInk = function(hex, k){ return window._mixHex(hex, '#000000', k==null?0.88:k); };
// A deep but still VISIBLY-tinted dark SURFACE from the accent: darken toward
// black only until it reaches a target luminance, so a dark accent (e.g. Spruce)
// lands on a readable dark teal instead of near-black, while a bright accent
// still reaches a deep dark. Used for the pre-auth login darks, where the ED's
// explicit Header/Dark Surface override isn't available (post-login surfaces use
// that override). No new colour literals -- reuses _brandInk/_luminance.
window._brandSurface = function(accent){
  for (var k = 0; k <= 0.95; k += 0.05){
    var c = window._brandInk(accent, k);
    var l = c ? window._luminance(c) : null;
    if (l != null && l <= 0.022) return c;
  }
  return window._brandInk(accent, 0.88);
};

// Relative luminance (WCAG) of a hex colour, 0..1.
window._luminance = function(hex){
  var h = String(hex||'').trim().replace('#','');
  if (h.length === 3) h = h[0]+h[0]+h[1]+h[1]+h[2]+h[2];
  if (!/^[0-9a-fA-F]{6}$/.test(h)) return null;
  var n = parseInt(h,16);
  var c = [(n>>16)&255, (n>>8)&255, n&255].map(function(v){ v/=255; return v<=0.03928 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); });
  return 0.2126*c[0] + 0.7152*c[1] + 0.0722*c[2];
};
function _contrast(l1, l2){ var a=Math.max(l1,l2), b=Math.min(l1,l2); return (a+0.05)/(b+0.05); }
// A readable "ink" version of the accent for TEXT on a light (white) surface:
// the accent darkened just enough to clear ~5:1 contrast, so a bright accent
// (e.g. yellow) becomes a legible dark-accent text colour while an already-dark
// accent (e.g. clay) is left essentially as-is. Returns null on a bad hex.
window._accentInk = function(accent){
  var lw = window._luminance('#ffffff');
  var la = window._luminance(accent);
  if (la == null) return null;
  if (_contrast(la, lw) >= 4.8) return accent;         // already readable as text
  var ink = accent;
  for (var m = 0.1; m <= 0.9; m += 0.05){
    ink = window._mixHex(accent, '#000000', m);
    if (ink && _contrast(window._luminance(ink), lw) >= 4.8) return ink;
  }
  return ink;
};
// Text colour to place ON an accent FILL (button, pill): black on a light
// accent, white on a dark one — whichever contrasts better.
window._onAccent = function(accent){
  var la = window._luminance(accent);
  if (la == null) return '#131313';
  return _contrast(la, window._luminance('#131313')) >= _contrast(la, window._luminance('#ffffff')) ? '#131313' : '#ffffff';
};

// ── Theme accent for PDF / print code (which can't read CSS variables) ───────
// _themeAccentHex/_themeAccentInkHex return the LIVE resolved --yellow /
// --accent-ink; the *Rgb variants return [r,g,b] for jsPDF. Use the ACCENT for
// FILLS (a coloured bar/header) and the INK for accent TEXT on white paper (a
// bright accent is unreadable there — same rule as the on-screen tokens).
window._themeAccentHex = function(){
  try { var v = getComputedStyle(document.documentElement).getPropertyValue('--yellow').trim(); if (v) return v; } catch(e){}
  return (window.NATION_CONFIG && window.NATION_CONFIG.primary_color) || (window.THEME_DEFAULTS && window.THEME_DEFAULTS.yellow) || '#9A4A1F';
};
window._themeAccentInkHex = function(){
  try { var v = getComputedStyle(document.documentElement).getPropertyValue('--accent-ink').trim(); if (v) return v; } catch(e){}
  return window._accentInk(window._themeAccentHex()) || '#6B6100';
};
window._themeOnAccentHex = function(){ return window._onAccent(window._themeAccentHex()); };
function _hexToRgbArr(hex){ var s = window._hexToRgbStr(hex); return s ? s.split(',').map(function(n){ return parseInt(n, 10); }) : [154, 74, 31]; }
window._themeAccentRgb    = function(){ return _hexToRgbArr(window._themeAccentHex()); };
window._themeAccentInkRgb = function(){ return _hexToRgbArr(window._themeAccentInkHex()); };
window._themeOnAccentRgb  = function(){ return _hexToRgbArr(window._themeOnAccentHex()); };

// Paint the dark surfaces (--dark/--dark2/--dark3) from the brand accent so the
// header aligns to the nation's brand colour. When the ED has NOT explicitly
// chosen a header colour (customDark falsy or the stock near-black), a deep ink
// is derived from the accent; otherwise the chosen colour is used and its two
// lighter companion surfaces are derived from it. A bad accent hex leaves the
// stock CSS palette untouched.
window._applyBrandDark = function(accent, customDark){
  var root  = document.documentElement;
  var D     = window.THEME_DEFAULTS || {};
  var stock = D.dark || '#111110';
  var defAccent = String(D.yellow || '').toLowerCase();
  var accentIsDefault = accent && String(accent).toLowerCase() === defAccent;
  // Header / dark surfaces:
  //  - an explicit non-stock header colour wins;
  //  - the platform-default accent keeps the curated default ink (so the brand's
  //    own Ink shows, not a near-black derivation of the accent);
  //  - a distinct brand accent derives a matching deep ink.
  var isCustom = customDark && String(customDark).toLowerCase() !== stock.toLowerCase();
  var base  = isCustom ? customDark : (accentIsDefault ? stock : window._brandSurface(accent));
  if (base){
    root.style.setProperty('--dark', base);
    var d2 = window._mixHex(base, '#ffffff', 0.06);
    var d3 = window._mixHex(base, '#ffffff', 0.14);
    if (d2) root.style.setProperty('--dark2', d2);
    if (d3) root.style.setProperty('--dark3', d3);
    // Login-page canvas: a touch DEEPER than --dark so the card lifts off a
    // brand-tinted dark instead of pure black. (Only the login screen reads
    // --login-bg; post-login pages use the light Birch page background.)
    var lbg = window._brandInk(base, 0.4);
    if (lbg) root.style.setProperty('--login-bg', lbg);
  }
  // Accent companions (hover + soft tint + rgba glow base) — derive from a
  // DISTINCT brand accent so hover/tint/glows don't stay the default clay on a
  // differently-coloured nation. The platform-default accent keeps the curated
  // --yellow-mid/--yellow-light/--accent-rgb from :root.
  if (accent && !accentIsDefault){
    var hov = window._mixHex(accent, '#000000', 0.20);
    var tnt = window._mixHex(accent, '#ffffff', 0.85);
    var rgb = window._hexToRgbStr(accent);
    if (hov) root.style.setProperty('--yellow-mid', hov);
    if (tnt) root.style.setProperty('--yellow-light', tnt);
    if (rgb) root.style.setProperty('--accent-rgb', rgb);
  }
  // Accent INK (readable accent text on light) + ON-ACCENT (text on an accent
  // fill) are derived for EVERY accent, since they must stay legible no matter
  // how light/dark the accent is. An explicit theme.accentInk override wins
  // (applied in _applyTheme after this).
  if (accent){
    var ink = window._accentInk(accent);
    if (ink) root.style.setProperty('--accent-ink', ink);
    root.style.setProperty('--on-accent', window._onAccent(accent));
  }
};

window._applyTheme = function(theme) {
  theme = theme || {};
  var root = document.documentElement;
  var fontKeys = { sans: true, serif: true };
  window.THEME_KEYS.forEach(function(k){
    var val = theme[k];
    if (fontKeys[k]) {
      var def = val && window.FONT_DEFS && window.FONT_DEFS[val];
      var css = def ? def.css : (val ? ("'" + val + "', " + (k==='serif'?'serif':'sans-serif')) : null);
      if (css) {
        if (def && def.google) window._loadGoogleFont(val);
        root.style.setProperty('--' + k, css);
      } else {
        root.style.removeProperty('--' + k);
      }
    } else {
      if (val) root.style.setProperty('--' + k, val);
      else     root.style.removeProperty('--' + k);
    }
  });
  // Header / dark surfaces follow the brand accent unless the ED has explicitly
  // overridden the header colour (theme.dark set to something other than stock).
  window._applyBrandDark(theme.yellow || (window.THEME_DEFAULTS||{}).yellow, theme.dark);
  // _applyBrandDark (above) re-derives --accent-ink from the accent it is handed.
  // A nation that brands via NATION_CONFIG.primary_color has no saved theme.yellow,
  // so the call above fell back to the platform-default accent and reset
  // --accent-ink to the default terracotta ink -- overwriting the correct,
  // nation-accent-derived ink that boot (shared-config.js) set. Re-derive it from
  // the nation's own accent so it stays the right hue instead of a leftover
  // terracotta brown. An explicit theme.accentInk override below still wins.
  if (!theme.yellow) {
    try {
      var _natAcc = (window.NATION_CONFIG && window.NATION_CONFIG.primary_color) || '';
      var _natInk = _natAcc && window._accentInk(_natAcc);
      if (_natInk) root.style.setProperty('--accent-ink', _natInk);
    } catch (_e) { /* keep whatever was set */ }
  }
  // Explicit tint override (Themes editor "Tint / highlight") wins over the
  // value derived from the accent. Handled here, not in the THEME_KEYS loop,
  // so leaving it unset doesn't wipe the derived/default --yellow-light.
  if (theme.tint) root.style.setProperty('--yellow-light', theme.tint);
  // Honour an accentInk override ONLY when it's actually readable as TEXT on a
  // light surface. A mistakenly light value (e.g. a leftover near-white) would
  // make every accent-ink label invisible -- in that case keep the readable ink
  // already derived from the accent above. Luminance <= ~0.2 is roughly a 4:1
  // contrast against white; we only reject clearly-too-light overrides.
  if (theme.accentInk) {
    var _inkLum = null;
    try { _inkLum = window._luminance(theme.accentInk); } catch(_e){ _inkLum = null; }
    if (_inkLum == null || _inkLum <= 0.2) root.style.setProperty('--accent-ink', theme.accentInk);
  }
  if (theme.accentHover)  root.style.setProperty('--yellow-mid', theme.accentHover);
  if (theme.borderStrong) root.style.setProperty('--border-strong', theme.borderStrong);
  if (theme.inputBorder)  root.style.setProperty('--input-border', theme.inputBorder);
  // Semantic status colours: set the base colour AND derive its light pill
  // background + border (a tint toward white) so the whole pill follows.
  function _semantic(colour, base, bgVar, borderVar){
    root.style.setProperty(base, colour);
    if (bgVar)     { var b = window._mixHex(colour, '#ffffff', 0.90); if (b) root.style.setProperty(bgVar, b); }
    if (borderVar) { var d = window._mixHex(colour, '#ffffff', 0.68); if (d) root.style.setProperty(borderVar, d); }
  }
  if (theme.success) _semantic(theme.success, '--success', '--success-bg', '--success-border');
  if (theme.danger)  _semantic(theme.danger,  '--danger',  '--danger-bg',  '--danger-border');
  if (theme.info)    _semantic(theme.info,     '--info-blue', '--info-blue-bg', null);
  if (theme.warning){ _semantic(theme.warning, '--warn-amber', '--warn-amber-bg', '--warn-amber-border'); root.style.setProperty('--warn-amber-text', theme.warning); }
  // Logo src + transparency — also covers the Themes panel preview thumbnail.
  document.querySelectorAll('img.hlogo, #login-logo, #theme_logo_preview').forEach(function(img){
    if (theme.logo) img.src = theme.logo;
    img.classList.toggle('logo-transparent', !!theme.logoTransparent);
  });
  // Cache logo in sessionStorage so renderAppHeader() can apply it
  // synchronously on subsequent page navigations, eliminating the flash
  // of the hardcoded fallback logo between DOMContentLoaded and settings load.
  try {
    if (theme.logo) {
      sessionStorage.setItem('clfn_logo_cache', theme.logo);
      sessionStorage.setItem('clfn_logo_transparent', theme.logoTransparent ? '1' : '');
    }
  } catch(e) {}
  // Favicon / bookmark icon — drive the tab + saved-link icon from the nation's
  // saved logo (Settings, persisted as theme.logo). No hardcoded brand here; if
  // the nation hasn't configured a logo yet, the browser default is left as-is.
  try {
    if (theme.logo && typeof _setFavicon === 'function') _setFavicon(theme.logo);
  } catch(e) {}
  // Cache the fully-resolved theme CSS custom properties (everything _applyTheme
  // set inline on <html>, incl. derived tokens) so the tiny inline <head> script
  // on each page can re-apply them SYNCHRONOUSLY before first paint on the next
  // navigation — eliminating the flash of the default colour scheme between page
  // load and settings load. Logo lives in its own cache (img src, not here).
  try {
    var _css = document.documentElement.style.cssText || '';
    if (_css) sessionStorage.setItem('clfn_theme_css', _css);
  } catch(e) {}
};

// _setFavicon — point the tab/bookmark icon at `href` (a data URL or path).
// Ensures both an "icon" and an "apple-touch-icon" link exist and updates them,
// so the browser tab/address bar AND iOS "Add to Home Screen" use the same
// nation logo. Pages ship no static icon link — this is the only source.
window._setFavicon = function(href) {
  if (!href) return;
  var head = document.head || document.getElementsByTagName('head')[0];
  if (!head) return;
  ['icon', 'apple-touch-icon'].forEach(function(rel) {
    // iOS "Add to Home Screen" ignores data-URI apple-touch-icons, so a nation
    // logo stored as a data URI must NOT overwrite the static app icon
    // (apple-touch-icon.png) — leave that in place for the home screen. The
    // browser-tab favicon ('icon') still takes the data-URI logo. A nation whose
    // logo is a real hosted URL still flows through to the home-screen icon.
    if (rel === 'apple-touch-icon' && /^data:/i.test(href)) return;
    var sel = (rel === 'icon')
      ? 'link[rel="icon"], link[rel="shortcut icon"]'
      : 'link[rel="apple-touch-icon"]';
    // Derive the mime from a data: URI (an SVG logo needs image/svg+xml, not the
    // old hardcoded image/png -- a type mismatch makes the browser ignore it).
    var _mime = (rel === 'icon') ? ((/^data:(image\/[a-z0-9.+-]+)/i.exec(href) || [null, 'image/png'])[1]) : '';
    var nodes = head.querySelectorAll(sel);
    if (nodes.length) {
      for (var i = 0; i < nodes.length; i++) { nodes[i].setAttribute('href', href); if (_mime) nodes[i].setAttribute('type', _mime); }
    } else {
      var l = document.createElement('link');
      l.setAttribute('rel', rel);
      if (_mime) l.setAttribute('type', _mime);
      l.setAttribute('href', href);
      head.appendChild(l);
    }
  });
};

// Apply the nation's saved logo as the favicon as early as possible, from the
// sessionStorage cache that _applyTheme writes on each load. This avoids a
// blank icon between page load and the settings fetch on navigations, and keeps
// everything nation-config-driven (no hardcoded brand image).
try {
  var _cachedLogo = sessionStorage.getItem('clfn_logo_cache');
  if (_cachedLogo) window._setFavicon(_cachedLogo);
} catch(e) {}

// ── jsPDF lazy-loader (single implementation) ─────────────────────────────
// Loads jsPDF (and optionally the autotable plugin) from the CSP-allowlisted
// CDN on first use. Every per-file copy of this loader delegated here in the
// audit cleanup (notifications.js, labels.js, projects-init.js,
// inspections-init.js, shared-data.js exports, finance-pdf-jspdf.js) — do not
// re-add a local one. Returns a Promise resolving to the jsPDF constructor.
// Unlike some of the old copies, this correctly loads autotable even when
// jsPDF itself is already present (a page that first generated a plain PDF
// used to throw `doc.autoTable is not a function` on its next table export).
window.loadJsPdf = function loadJsPdf(opts) {
  opts = opts || {};
  var JS_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
  var AT_SRC = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.5.31/jspdf.plugin.autotable.min.js';
  function haveJs(){ return !!(window.jspdf && window.jspdf.jsPDF); }
  function haveAt(){ return !!(haveJs() && window.jspdf.jsPDF.API && window.jspdf.jsPDF.API.autoTable); }
  function addScript(src) {
    return new Promise(function(resolve, reject){
      // Dedupe: reuse an in-flight/loaded tag rather than injecting twice.
      var existing = document.querySelector('script[src="' + src + '"]');
      if (existing) {
        if (existing.dataset.jspdfLoaded) return resolve(undefined);
        existing.addEventListener('load',  function(){ resolve(undefined); });
        existing.addEventListener('error', function(){ reject(new Error('script load failed: ' + src)); });
        return;
      }
      var s = document.createElement('script');
      s.src = src;
      s.onload  = function(){ s.dataset.jspdfLoaded = '1'; resolve(undefined); };
      // Remove the tag on failure: a <script> that already fired `error` never
      // re-dispatches it, so a left-behind stale tag made the NEXT loadJsPdf call
      // attach listeners that never fire and the retry promise hung forever.
      s.onerror = function(){ try { if (s.parentNode) s.parentNode.removeChild(s); } catch(e){} reject(new Error('script load failed: ' + src)); };
      document.head.appendChild(s);
    });
  }
  var p = haveJs() ? Promise.resolve() : addScript(JS_SRC);
  if (opts.autotable) p = p.then(function(){ return haveAt() ? null : addScript(AT_SRC); });
  return p.then(function(){
    if (!haveJs()) throw new Error('jsPDF unavailable');
    if (typeof window._posHookJsPdf === 'function') window._posHookJsPdf();
    return window.jspdf.jsPDF;
  });
};

// ── JSZip lazy-loader (single implementation) ─────────────────────────────
// Resolves to the JSZip constructor. Same CSP-allowlisted CDN as jsPDF.
window.loadJsZip = function loadJsZip() {
  var w = /** @type {any} */ (window);
  if (w.JSZip) return Promise.resolve(w.JSZip);
  return new Promise(function(resolve, reject){
    var s = document.createElement('script');
    s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js';
    s.onload  = function(){ w.JSZip ? resolve(w.JSZip) : reject(new Error('JSZip unavailable')); };
    s.onerror = function(){ s.remove(); reject(new Error('script load failed: ' + s.src)); };
    document.head.appendChild(s);
  });
};

// ── Position names in generated documents ─────────────────────────────────
// PDFs (jsPDF + autotable) and print windows draw text straight from the
// built-in position names. These two hooks pass that text through posify()
// so a renamed position (Settings -> Nation -> Position names) appears on
// notices, agreements, vouchers and reports. Both are no-ops until a position
// is renamed.
window._posHookJsPdf = function(){
  try {
    var J = window.jspdf && window.jspdf.jsPDF;
    if (!J || !J.API || J.__posHooked) return;
    J.__posHooked = true;
    if (!Array.isArray(J.API.events)) J.API.events = [];
    // jsPDF plugin hook: runs on every new document, with `this` = the doc.
    J.API.events.push(['initialized', function(){
      var doc = this;
      if (!doc || typeof window.posify !== 'function') return;
      function px(t){
        if (typeof t === 'string') return window.posify(t);
        if (Array.isArray(t)) return t.map(function(x){ return typeof x === 'string' ? window.posify(x) : x; });
        return t;
      }
      ['text', 'splitTextToSize', 'getTextWidth', 'textWithLink'].forEach(function(fn){
        var orig = doc[fn];
        if (typeof orig !== 'function') return;
        doc[fn] = function(t){
          var args = Array.prototype.slice.call(arguments);
          args[0] = px(t);
          return orig.apply(doc, args);
        };
      });
    }]);
  } catch(e) { /* never block PDF generation */ }
};
(function(){
  function hook(){ if (typeof window._posHookJsPdf === 'function') window._posHookJsPdf(); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', hook); else hook();
  window.addEventListener('load', hook);
  // Print windows: translate the HTML written into a new blank window.
  try {
    var _open = /** @type {any} */ (window.open);
    if (typeof _open === 'function' && !_open.__posWrapped) {
      var wrapped = function(){
        var w = _open.apply(window, arguments);
        try {
          if (w && w.document && typeof window.posifyActive === 'function' && window.posifyActive()) {
            var d = w.document;
            ['write', 'writeln'].forEach(function(fn){
              var orig = d[fn];
              if (typeof orig !== 'function') return;
              d[fn] = function(){
                var a = Array.prototype.map.call(arguments, function(x){ return typeof x === 'string' ? window.posify(x) : x; });
                return orig.apply(d, a);
              };
            });
          }
        } catch(e) { /* cross-origin or blocked popup: leave as-is */ }
        return w;
      };
      wrapped.__posWrapped = true;
      window.open = wrapped;
    }
  } catch(e) {}
})();

// ── PWA / offline (Phase O1) ──────────────────────────────────────────────
// Register the service worker (sw.js) so the app shell + PDF libraries are
// cached and staff can open the app and generate/sign forms with no internet,
// and inject the web-app manifest link so it can be installed to a device home
// screen. Both are best-effort and never block boot.
(function(){
  try {
    if (!document.querySelector('link[rel="manifest"]')) {
      var l = document.createElement('link');
      l.rel = 'manifest';
      l.href = 'manifest.json';
      (document.head || document.documentElement).appendChild(l);
    }
    // Static home-screen icon. iOS "Add to Home Screen" needs a real hosted PNG
    // (it ignores the data-URI nation logo), so ship a neutral house app icon.
    // _setFavicon deliberately won't overwrite this with a data-URI logo.
    var _head = document.head || document.documentElement;
    if (!document.querySelector('link[rel="apple-touch-icon"]')) {
      var ai = document.createElement('link');
      ai.setAttribute('rel', 'apple-touch-icon');
      ai.setAttribute('href', 'apple-touch-icon.png');
      _head.appendChild(ai);
    }
    // Standard cross-browser PWA meta (the modern replacement for the Apple one).
    if (!document.querySelector('meta[name="mobile-web-app-capable"]')) {
      var mcap = document.createElement('meta');
      mcap.setAttribute('name', 'mobile-web-app-capable');
      mcap.setAttribute('content', 'yes');
      _head.appendChild(mcap);
    }
    // Kept for older iOS Safari, which still only honours the apple- prefix.
    if (!document.querySelector('meta[name="apple-mobile-web-app-capable"]')) {
      var cap = document.createElement('meta');
      cap.setAttribute('name', 'apple-mobile-web-app-capable');
      cap.setAttribute('content', 'yes');
      _head.appendChild(cap);
    }
    if (!document.querySelector('meta[name="apple-mobile-web-app-title"]')) {
      var t = document.createElement('meta');
      t.setAttribute('name', 'apple-mobile-web-app-title');
      // Nation-neutral fallback; the browser tab still shows the nation title.
      t.setAttribute('content', (window.NATION_CONFIG && (NATION_CONFIG.short || NATION_CONFIG.display_name)) || 'Housing');
      _head.appendChild(t);
    }
  } catch(e){}
  if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator) {
    window.addEventListener('load', function(){
      navigator.serviceWorker.register('sw.js').catch(function(e){ console.warn('[sw] register failed:', e); });
    });
  }
})();

// ═══════════════════════════════════════════════════════════════════════
// formatPhone — canonical phone-string formatter "(705)-555-0100".
// Strips non-digits, caps at 10 digits, and emits the parens + dash form
// progressively as the user types: "(705)-555-0100" / "(705)-555" /
// "(705" depending on length. Used by both the typing-side fmtPhone(input)
// helper and every display surface that renders a stored phone value, so
// legacy strings like "705-555-0100" or "7055550100" all reformat to
// "(705)-555-0100" without a DB migration.
// ═══════════════════════════════════════════════════════════════════════
window.formatPhone = function(str){
  var v = String(str || '').replace(/\D/g, '');
  // Drop a leading NANP country code so typing/pasting "1 705 372 5639" doesn't
  // shift the 1 into the area code -> "(170)-537-...". Only when 11 digits
  // starting with 1 (a real 10-digit number starting with 1 isn't valid NANP).
  if (v.length === 11 && v.charAt(0) === '1') v = v.slice(1);
  v = v.slice(0, 10);
  if (v.length >= 7) return '(' + v.slice(0, 3) + ')-' + v.slice(3, 6) + '-' + v.slice(6);
  if (v.length >= 4) return '(' + v.slice(0, 3) + ')-' + v.slice(3);
  return v ? '(' + v : '';
};

// Canonical fmtPhone — the oninput handler every phone <input> uses
// (oninput="fmtPhone(this)"). Defined here (shared.js loads on every page) so
// the contractor phone fields rendered by shared-data.js on contractors /
// renos / rfq / finance.html — which do NOT load housing-app.js — no longer
// throw "ReferenceError: fmtPhone is not defined" on every keystroke. Thin
// wrapper around formatPhone; the old housing-app.js copy is removed.
// Also flags a COMPLETED number that isn't valid NANP (area code and exchange
// must start 2-9) with the .phone-invalid class (red border, shared.css).
// Blank or still-typing (< 10 digits) is never flagged. formatPhone has already
// dropped a leading country code, so a complete number is exactly 10 digits.
window.fmtPhone = function(input){
  if (!input) return;
  input.value = (typeof formatPhone === 'function') ? formatPhone(input.value) : input.value;
  try {
    var d = String(input.value || '').replace(/\D/g, '');
    var bad = d.length === 10 && !/^[2-9]\d{2}[2-9]\d{6}$/.test(d);
    if (input.classList) input.classList.toggle('phone-invalid', bad);
    // Only touch the tooltip we set ourselves, so a field's own title survives.
    if (bad) {
      input.title = 'This does not look like a valid phone number - check the area code and digits.';
      input.setAttribute('data-phone-tip', '1');
    } else if (input.getAttribute('data-phone-tip')) {
      input.title = '';
      input.removeAttribute('data-phone-tip');
    }
  } catch (e) {}
};

// ── Hover looks don't stick after a tap (iPad audit L2) ─────────────────────
// ~30 elements swap colours with inline onmouseover/onmouseout. On a touch
// screen the browser fires the emulated mouseover on a tap, but the matching
// mouseout only when the user taps somewhere ELSE, so the hover look stuck.
// After a finger/Pencil tap, run each hovered element's own onmouseout (they
// only reset `this.style`) a moment later, so the tap still flashes the hover
// look as feedback. Mouse input is untouched.
(function(){
  var lastTouch = 0;
  document.addEventListener('pointerdown', function(e){
    if (e.pointerType && e.pointerType !== 'mouse') lastTouch = Date.now();
  }, true);
  document.addEventListener('mouseover', function(e){
    if (Date.now() - lastTouch > 1000) return;   // a real mouse hover
    /** @type {any} */
    var el = e.target;
    var hit = [];
    while (el && el.nodeType === 1) {
      if (typeof el.onmouseout === 'function') hit.push(el);
      el = el.parentNode;
    }
    if (!hit.length) return;
    setTimeout(function(){
      hit.forEach(function(h){
        if (!h.isConnected) return;
        try { h.onmouseout.call(h, null); } catch (err) { /* cosmetic only */ }
      });
    }, 250);
  }, true);
})();

// ── Tooltips on touch screens (iPad audit L3) ───────────────────────────────
// title="…" tooltips only appear on mouse hover, so on an iPad/phone their
// text (some of it real instructions, e.g. "enter the ORIGINAL application
// date") was unreachable. On touch input only:
//  - tapping into a field that has a title shows it as a hint bubble;
//  - pressing and holding (~0.5 s) any other element with a title shows it,
//    and the tap that ends the hold doesn't also trigger the button.
// The bubble closes on the next touch, on scroll, or after 6 s. Mouse users
// still get the browser's normal tooltip; nothing changes on desktop.
(function(){
  var bubble = null, hideTimer = null, holdTimer = null, swallowUntil = 0;
  var startX = 0, startY = 0, lastTouch = 0;
  var FIELD = /^(INPUT|TEXTAREA|SELECT)$/;

  function hide(){
    clearTimeout(hideTimer);
    if (bubble && bubble.parentNode) bubble.parentNode.removeChild(bubble);
    bubble = null;
  }
  function show(el){
    var text = el && el.getAttribute('title');
    if (!text || !String(text).trim()) return false;
    hide();
    bubble = document.createElement('div');
    bubble.setAttribute('role', 'tooltip');
    bubble.textContent = text;
    bubble.style.cssText = 'position:fixed;z-index:2147483000;max-width:min(320px,90vw);'
      + 'padding:8px 11px;border-radius:8px;font-size:13px;line-height:1.4;'
      + 'font-family:inherit;pointer-events:none;'
      + 'background:var(--text, var(--cp-text, #1f2937));color:var(--surface, var(--cp-surface, #fff));'
      + 'box-shadow:var(--shadow, none);';
    document.body.appendChild(bubble);
    var r = el.getBoundingClientRect(), b = bubble.getBoundingClientRect();
    var vw = window.innerWidth, vh = window.innerHeight;
    var left = Math.max(8, Math.min(r.left, vw - b.width - 8));
    var top = r.bottom + 8;
    if (top + b.height > vh - 8) top = Math.max(8, r.top - b.height - 8);
    bubble.style.left = left + 'px';
    bubble.style.top = top + 'px';
    hideTimer = setTimeout(hide, 6000);
    return true;
  }
  function cancelHold(){ clearTimeout(holdTimer); holdTimer = null; }

  document.addEventListener('pointerdown', function(e){
    if (!e.pointerType || e.pointerType === 'mouse') return;
    lastTouch = Date.now();
    hide(); cancelHold();
    /** @type {any} */
    var t = e.target;
    var el = t && t.closest ? t.closest('[title]') : null;
    if (!el || FIELD.test(el.tagName) || el.isContentEditable) return;
    startX = e.clientX; startY = e.clientY;
    holdTimer = setTimeout(function(){
      holdTimer = null;
      if (show(el)) swallowUntil = Date.now() + 1500;
    }, 500);
  }, true);
  document.addEventListener('pointermove', function(e){
    if (holdTimer && (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10)) cancelHold();
  }, true);
  document.addEventListener('pointerup', cancelHold, true);
  document.addEventListener('pointercancel', cancelHold, true);
  // The release after a hold must not also press the button underneath.
  document.addEventListener('click', function(e){
    if (Date.now() < swallowUntil) { swallowUntil = 0; e.preventDefault(); e.stopPropagation(); }
  }, true);
  // Tapping into a titled field shows its hint.
  document.addEventListener('focusin', function(e){
    /** @type {any} */
    var el = e.target;
    if (Date.now() - lastTouch > 1500) return;   // keyboard / mouse focus
    if (el && FIELD.test(el.tagName) && el.getAttribute('title')) show(el);
  }, true);
  document.addEventListener('focusout', function(){ if (bubble) hide(); }, true);
  window.addEventListener('scroll', function(){ if (bubble) hide(); }, true);
})();

// ── Signature pad touch tracker (iPad audit P7) ─────────────────────────────
// One stroke follows ONE touch. The pads used e.touches[0], so a resting palm
// (or a second finger) could start, hijack or restart a stroke, and with no
// touchcancel handler an interrupted stroke stayed "on". This tracker:
//  - locks a stroke to the touch that started it (by identifier) and ignores
//    every other touch until that one lifts or is cancelled;
//  - once an Apple Pencil has been used on the pad, ignores finger/palm
//    touches on it (touchType 'direct') -- palm rejection while writing;
//  - ignores very large contact areas (radius > 40px), which are palms.
// Usage: var tr = sigTouchTracker(); start: t = tr.start(e) (null = ignore);
// move: t = tr.find(e.touches); end/cancel: if (tr.end(e)) stop drawing.
window.sigTouchTracker = function () {
  var id = null, stylusSeen = false;
  function isPalm(t) { return Math.max(t.radiusX || 0, t.radiusY || 0) > 40; }
  return {
    start: function (e) {
      if (id !== null) return null;                    // a stroke is already in progress
      var ts = e.changedTouches || [], i, t;
      for (i = 0; i < ts.length; i++) if (ts[i].touchType === 'stylus') stylusSeen = true;
      for (i = 0; i < ts.length; i++) {
        t = ts[i];
        if (stylusSeen && t.touchType !== 'stylus') continue;
        if (isPalm(t)) continue;
        id = t.identifier;
        return t;
      }
      return null;
    },
    find: function (list) {
      if (id === null || !list) return null;
      for (var i = 0; i < list.length; i++) if (list[i].identifier === id) return list[i];
      return null;
    },
    end: function (e) {
      if (id === null) return false;
      var ts = (e && e.changedTouches) || [];
      for (var i = 0; i < ts.length; i++) if (ts[i].identifier === id) { id = null; return true; }
      return false;
    }
  };
};

// ── Printing on iPad / iPhone (audit P2) ──────────────────────────────────
// iOS Safari won't print a hidden iframe (it prints the page behind it, or
// nothing), so on Apple touch devices print-preview documents go to a new
// tab instead. iPadOS reports itself as a Mac, hence the touch-point check.
window.isAppleTouchDevice = function(){
  var ua = navigator.userAgent || '';
  return /iPad|iPhone|iPod/.test(ua) || (/Macintosh/.test(ua) && (navigator.maxTouchPoints || 0) > 1);
};
// Write a full HTML document into a new tab and print it. Call it straight
// from the tap (no await before it). Returns false if the tab was blocked,
// so the caller can fall back to its own method.
window.printDocInTab = function(html){
  /** @type {Window|null} */
  var w = null;
  try { w = window.open('', '_blank'); } catch (e) { w = null; }
  if (!w) return false;
  try { w.document.open(); w.document.write(html); w.document.close(); }
  catch (e) { try { w.close(); } catch (_e) {} return false; }
  var printed = false;
  var go = function(){ if (printed) return; printed = true; try { w.focus(); w.print(); } catch (e) {} };
  try { w.addEventListener('load', function(){ setTimeout(go, 150); }); } catch (e) {}
  setTimeout(go, 800);                       // in case load already fired
  return true;
};

// ── "Add to Home Screen" prompt (phones + tablets; iPad audit M1) ───────────
// Shown on the staff home screen and the contractor portal's work-order list
// on a phone or tablet that is NOT already running the installed app.
// iPhone/iPad: Share -> "Add to Home Screen" steps (Safari also clears a
// website's stored data -- incl. unsent offline work -- after 7 days without a
// visit; Home Screen apps are exempt). Android: a one-tap Install button when
// the browser offers one (beforeinstallprompt), else menu steps. "Not now"
// hides it for 14 days, "Don't show again" for good, per app. Each app's own
// manifest decides what the icon opens (contractor-manifest.json -> portal).
// Self-styled: staff tokens first, contractor-portal tokens second, so it fits
// both (the portal doesn't load shared.css).
(function () {
  var deferred = null;                       // Android's install event, if offered
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();                      // we show our own prompt instead
    deferred = e;
  });
  window.addEventListener('appinstalled', function () {
    deferred = null;
    var box = document.getElementById('app_install_hint');
    if (box && box.parentNode) box.parentNode.removeChild(box);
  });

  function isStandalone() {
    try {
      return /** @type {any} */ (window.navigator).standalone === true ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    } catch (e) { return false; }
  }
  function isApple() { return typeof window.isAppleTouchDevice === 'function' && window.isAppleTouchDevice(); }
  function isAndroid() { return /Android/i.test(navigator.userAgent || ''); }
  function deviceWord() {
    var ua = navigator.userAgent || '';
    if (/iPhone|iPod/.test(ua)) return 'iPhone';
    if (isApple()) return 'iPad';
    if (/Mobile/i.test(ua)) return 'phone';
    return 'tablet';
  }
  function keyFor(app) { return 'clfn_install_hint_' + (app || 'staff'); }
  function snoozed(app) {
    try {
      var v = localStorage.getItem(keyFor(app));
      if (!v) return false;
      return v === 'never' || Date.now() < Number(v);
    } catch (e) { return false; }
  }
  function remember(app, v) { try { localStorage.setItem(keyFor(app), v); } catch (e) {} }

  var C = {
    surface: 'var(--surface, var(--card, #fffdf9))',
    text:    'var(--text, var(--ink, #26221c))',
    muted:   'var(--muted, #57503f)',
    border:  'var(--border, var(--line, #d8cfc0))',
    accent:  'var(--yellow, var(--cp-accent, #1f2937))',
    onAcc:   'var(--on-accent, var(--cp-accent-ink, #ffffff))'
  };

  // opts.app: 'staff' (default) | 'contractor' (separate snooze per app)
  // opts.force: show regardless of device / snooze (for testing)
  window.maybeShowInstallHint = function (opts) {
    opts = opts || {};
    var app = opts.app || 'staff';
    if (!opts.force) {
      if (!(isApple() || isAndroid())) return;       // phones + tablets only
      if (isStandalone() || snoozed(app)) return;
    }
    if (document.getElementById('app_install_hint')) return;

    var dev = deviceWord();
    var portal = app === 'contractor';               // larger, darker text there
    var how, why;
    if (isApple()) {
      how = 'Tap the <b>Share</b> button (the square with an arrow), then <b>Add to Home Screen</b>.';
      why = ' Open it from your Home Screen from now on: Safari clears a website’s saved data after 7 days without a visit, which can lose work that hasn’t uploaded yet.';
    } else if (deferred) {
      how = 'Tap <b>Install</b> to add it to your Home Screen.';
      why = ' It opens like an app, one tap away.';
    } else {
      how = 'Open your browser’s menu (⋮), then choose <b>Add to Home screen</b> or <b>Install app</b>.';
      why = ' It opens like an app, one tap away.';
    }
    var btn = function (act, label, primary) {
      return '<button type="button" data-ih="' + act + '" style="font:inherit;font-weight:600;font-size:13px;'
        + 'width:auto;margin:0;'                     // the portal's button rule is full-width
        + 'padding:7px 14px;border-radius:8px;cursor:pointer;'
        + (primary ? 'background:' + C.accent + ';color:' + C.onAcc + ';border:1px solid ' + C.accent + ';'
                   : 'background:transparent;color:' + C.text + ';border:1px solid ' + C.border + ';')
        + '">' + label + '</button>';
    };
    var box = document.createElement('div');
    box.id = 'app_install_hint';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', 'Add this app to your Home Screen');
    box.style.cssText = 'position:fixed;left:12px;right:84px;max-width:520px;'
      + 'bottom:calc(12px + env(safe-area-inset-bottom, 0px));z-index:140;'
      + 'background:' + C.surface + ';color:' + C.text + ';border:1px solid ' + C.border + ';'
      + 'border-left:4px solid ' + C.accent + ';border-radius:12px;'
      + 'box-shadow:var(--shadow);padding:14px 16px;'
      + 'font-family:var(--sans, -apple-system, sans-serif);font-size:' + (portal ? '15px' : '13px') + ';line-height:1.45;';
    box.innerHTML =
        '<div style="font-weight:700;font-size:' + (portal ? '16px' : '14px') + ';margin-bottom:4px;">Add this app to your ' + dev + '’s Home Screen</div>'
      + '<div style="color:' + (portal ? C.text : C.muted) + ';">' + how + why + '</div>'
      + '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px;">'
      +   (deferred && !isApple() ? btn('install', 'Install', true) + btn('later', 'Not now', false)
                                  : btn('later', 'Not now', true))
      +   btn('never', 'Don’t show again', false)
      + '</div>';
    var close = function () { if (box.parentNode) box.parentNode.removeChild(box); };
    box.addEventListener('click', function (e) {
      var t = /** @type {any} */ (e.target);
      var b = t && t.closest ? t.closest('[data-ih]') : null;
      if (!b) return;
      var a = b.getAttribute('data-ih');
      if (a === 'install' && deferred) {
        var ev = deferred; deferred = null;
        try {
          ev.prompt();
          Promise.resolve(ev.userChoice).then(function (c) {
            if (c && c.outcome === 'accepted') remember(app, 'never');
          }, function () {});
        } catch (err) {}
        close();
        return;
      }
      if (!opts.force) remember(app, a === 'never' ? 'never' : String(Date.now() + 14 * 864e5));
      close();
    });
    document.body.appendChild(box);
  };
})();

// ═══════════════════════════════════════════════════════════════════════
// openPendingTab — open a file whose link must be fetched first (a signed
// Storage URL) without tripping the pop-up blocker. Safari (on by default on
// iPad) blocks window.open() that runs after an await/then, because it's no
// longer inside the tap. So: call this FIRST, synchronously in the tap handler
// (before any await), then hand it the URL once it resolves:
//
//   var tab = openPendingTab();
//   var url = await sbGetSignedUrl(path);
//   if (url) tab.go(url); else { tab.fail(); showToast(...); }
//
// go() points the pre-opened blank tab at the URL (detaching it from this page
// first); if the browser blocked even the blank tab it falls back to a plain
// window.open. fail() closes the blank tab so a failed fetch leaves nothing
// behind. Call exactly one of them.

// ═══════════════════════════════════════════════════════════════════════
window.openPendingTab = function(){
  /** @type {Window|null} */
  var w = null;
  try { w = window.open('', '_blank'); } catch (e) { w = null; }
  var done = false;
  return {
    ok: !!w,          // false when even the blank tab was blocked
    go: function(url){
      if (done) return; done = true;
      if (!url) { if (w && !w.closed) { try { w.close(); } catch (e) {} } return; }
      if (w && !w.closed) {
        try { w.opener = null; } catch (e) {}
        try { w.location.href = url; return; } catch (e) {}
      }
      window.open(url, '_blank', 'noopener');
    },
    fail: function(){
      if (done) return; done = true;
      if (w && !w.closed) { try { w.close(); } catch (e) {} }
    }
  };
};

// ── Branded PDF previews on iPad / iPhone (iPad audit P6) ───────────────────
// The letterhead print buttons (application, Maintenance Request, Work Order,
// Contractor Agreement) build the PDF after awaits (jsPDF + logo load), then
// open it -- too late for Safari's pop-up blocker on iPad, so it fell back to
// a download. On an Apple touch device, call pdfPreviewBegin() FIRST in the
// tap: it pre-opens the tab and parks it; _makePdfDoc's openDoc() takes it
// (pdfPreviewTake) and points it at the finished PDF. pdfPreviewFail() closes
// a still-parked tab (generator error / returned without opening). Desktop:
// begin() is a no-op and openDoc() behaves exactly as before.
window._pdfPreviewTab = null;
window.pdfPreviewBegin = function(){
  if (typeof window.isAppleTouchDevice !== 'function' || !window.isAppleTouchDevice()) return null;
  window.pdfPreviewFail();
  var tab = window.openPendingTab();
  if (!tab.ok) return null;
  window._pdfPreviewTab = tab;
  // Safety net: never leave a blank tab parked if nothing claims it.
  setTimeout(function(){ if (window._pdfPreviewTab === tab) window.pdfPreviewFail(); }, 30000);
  return tab;
};
window.pdfPreviewTake = function(){
  var t = window._pdfPreviewTab; window._pdfPreviewTab = null; return t;
};
window.pdfPreviewFail = function(){
  var t = window._pdfPreviewTab; window._pdfPreviewTab = null;
  if (t) t.fail();
};

// ═══════════════════════════════════════════════════════════════════════
// formatCurrency — canonical "$1,234.56" formatter for any rendered dollar
// amount in the app. Always uses en-CA so commas + dot-decimal stay
// consistent regardless of the browser's locale. Single source of truth
// — every dollar( ), _ctFmtCurrency, and inline `'$'+x.toLocaleString()`
// site should resolve through here so the app reads as one product.
// ═══════════════════════════════════════════════════════════════════════
window.formatCurrency = function(n){
  var v = Number(n) || 0;
  return '$' + v.toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
};

// ═══════════════════════════════════════════════════════════════════════
// Notes thread — ONE shared chat-style renderer for every notes surface
// (TIC, approval scorecard, contractor card, maintenance requests, finance,
// contractor portal). Styled like a messaging thread: an avatar initial, a
// "Name · Role · time" header, and a message bubble. Theme-token styles live
// in shared.css (.notes-thread / .note-msg / .note-avatar / .note-bubble).
//
//   window.notesThreadHtml(notes, opts)      -> HTML string (for string builders)
//   window.renderNotesThread(mountEl, notes, opts)  -> sets mountEl.innerHTML
//
// `notes` is an array of loosely-shaped objects; each is normalised to
//   { author, role, text, at }  reading common field aliases, so a caller can
//   pass tenant_notes rows, SOW contractorNotes, finance notes, etc. as-is.
// opts: { order:'asc'(default, newest at bottom)|'desc', emptyText, maxLen }.
// ═══════════════════════════════════════════════════════════════════════
window._notesEsc = function(s){
  return String(s == null ? '' : s).replace(/[&<>"]/g, function(c){
    return ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;' })[c];
  });
};
window._notesFmtDT = function(at){
  if(!at) return '';
  var t = Date.parse(at);
  if(isNaN(t)) return String(at);
  try {
    return new Date(t).toLocaleString('en-CA', { month:'short', day:'numeric', hour:'numeric', minute:'2-digit' });
  } catch(e){ return String(at).slice(0,16).replace('T',' '); }
};
window.notesThreadHtml = function(notes, opts){
  opts = opts || {};
  var esc = window._notesEsc;
  var list = (Array.isArray(notes) ? notes : []).filter(Boolean).map(function(n){
    return {
      author: n.author || n.author_name || n.by || n.byName || n.author_email || 'Unknown',
      role:   n.role || n.author_role || '',
      text:   (n.text != null ? n.text : (n.body != null ? n.body : (n.note != null ? n.note : ''))),
      at:     n.at || n.created_at || n.createdAt || n.date || n.savedAt || ''
    };
  }).filter(function(n){ return String(n.text).trim() !== ''; });
  var asc = (opts.order !== 'desc');
  list.sort(function(a, b){ var at = Date.parse(a.at)||0, bt = Date.parse(b.at)||0; return asc ? at - bt : bt - at; });
  if(!list.length){
    return '<div class="notes-thread-empty">' + esc(opts.emptyText || 'No notes yet.') + '</div>';
  }
  return '<div class="notes-thread">' + list.map(function(n){
    var who = String(n.author || 'Unknown');
    var initial = who.trim().charAt(0) || '?';
    var when = window._notesFmtDT(n.at);
    return '<div class="note-msg">'
      + '<div class="note-avatar" aria-hidden="true">' + esc(initial) + '</div>'
      + '<div class="note-main">'
      +   '<div class="note-head"><span class="note-author">' + esc(who) + '</span>'
      +     (n.role ? '<span class="note-role"> &middot; ' + esc(n.role) + '</span>' : '')
      +     (when   ? '<span class="note-time"> &middot; ' + esc(when) + '</span>' : '')
      +   '</div>'
      +   '<div class="note-bubble">' + esc(n.text) + '</div>'
      + '</div></div>';
  }).join('') + '</div>';
};
window.renderNotesThread = function(mountEl, notes, opts){
  if(typeof mountEl === 'string') mountEl = document.getElementById(mountEl);
  if(!mountEl) return;
  mountEl.innerHTML = window.notesThreadHtml(notes, opts);
};

// ═══════════════════════════════════════════════════════════════════════
// fmtCurrency — input-side live formatter (called from oninput).
// Strips non-numeric chars while the user types, keeps at most one
// decimal point and two fraction digits, emits e.g. "1,234.56" WITHOUT
// the $ sign so the input stays editable. The $ is added at display
// time via formatCurrency.
//
// Used by housing-app.js currency inputs (income, arrears, etc.) via
// the existing oninput="fmtCurrency(this)" attribute, which previously
// referred to an undefined global and silently no-op'd.
// ═══════════════════════════════════════════════════════════════════════
window.fmtCurrency = function(input){
  if (!input) return;
  var raw     = String(input.value || '').replace(/[^\d.]/g, '');
  var parts   = raw.split('.');
  // Drop leading zeros on the integer part (so "01234" → "1,234").
  var intPart = parts[0].replace(/^0+(?=\d)/, '');
  // Reattach the decimal portion, capped at two digits.
  var decPart = parts.length > 1 ? '.' + parts.slice(1).join('').slice(0, 2) : '';
  if (!intPart && !decPart) { input.value = ''; return; }
  input.value = (intPart ? Number(intPart).toLocaleString('en-CA') : '0') + decPart;
};

// Parse a "$1,234.56" / "1,234.56" / "1234" style string back into a
// number. Useful at save-time when the input value carries display
// formatting that the DB shouldn't store.
window.parseCurrency = function(str){
  if (str == null) return 0;
  return parseFloat(String(str).replace(/[^0-9.-]/g, '')) || 0;
};

// ═══════════════════════════════════════════════════════════════════════
// showConfirm — branded replacement for native window.confirm().
// Renders a centered modal using the standard .modal-hdr / .modal-body
// pattern, returns a Promise<boolean>. Pass `danger: true` for destructive
// actions (red confirm button instead of yellow primary).
//
//   showConfirm({
//     title: 'Reset theme?',
//     message: 'This clears any saved colors.',
//     confirmText: 'Reset',           // optional, default 'Confirm'
//     cancelText:  'Cancel',          // optional
//     danger:      true               // optional, red confirm button
//   }).then(function(ok){ if (ok) ... });
// ═══════════════════════════════════════════════════════════════════════
// showConfirm — styled replacement for native confirm().
// Returns Promise<boolean> by default, OR Promise<{ok, checked}> when
// opts.checkbox is passed (so callers can read an opt-in toggle inline
// with the confirm). The mixed return type keeps every existing
// `if (ok) ...` caller working unchanged.
//
//   opts.checkbox: { label: '...', defaultChecked: true } — optional
window.showConfirm = function(opts) {
  opts = opts || {};
  return new Promise(function(resolve){
    var ov = document.createElement('div');
    ov.className = 'modal-overlay modal-overlay-centered modal-z-1100 is-open';
    var btnClass    = opts.danger ? 'btn btn-danger' : 'btn btn-primary';
    var hasCheckbox = !!(opts.checkbox && opts.checkbox.label);
    var detailHtml  = opts.detail
      ? '<div style="margin-top:12px;background:var(--bg);border:1px solid var(--border);border-left:3px solid var(--yellow);border-radius:7px;padding:11px 14px;">'
          + opts.detail
        + '</div>'
      : '';
    var checkboxHtml = hasCheckbox
      ? '<label style="display:flex;align-items:flex-start;gap:8px;margin-top:12px;font-size:13px;cursor:pointer;line-height:1.4;">' +
          '<input type="checkbox" data-cn-checkbox' + (opts.checkbox.defaultChecked ? ' checked' : '') + ' style="margin-top:3px;flex-shrink:0;cursor:pointer;accent-color:var(--yellow);"/>' +
          '<span>' + opts.checkbox.label + '</span>' +
        '</label>'
      : '';
    // opts.checkboxes: [{ id, label, defaultChecked }] — a multi-select list
    // (e.g. pick which contacts receive an email). Labels are trusted HTML,
    // so callers must pre-escape. Resolves { ok, items:{id:bool}, selected:[ids] }.
    var hasCheckboxes = !!(opts.checkboxes && opts.checkboxes.length);
    var checkboxesHtml = hasCheckboxes
      ? '<div style="margin-top:12px;display:flex;flex-direction:column;gap:7px;">' +
          opts.checkboxes.map(function(cb, i){
            return '<label style="display:flex;align-items:flex-start;gap:8px;font-size:13px;cursor:pointer;line-height:1.4;">' +
                '<input type="checkbox" data-cn-multi="' + i + '"' + (cb.defaultChecked ? ' checked' : '') + ' style="margin-top:3px;flex-shrink:0;cursor:pointer;accent-color:var(--yellow);"/>' +
                '<span>' + (cb.label || '') + '</span>' +
              '</label>';
          }).join('') +
        '</div>'
      : '';
    ov.innerHTML =
      '<div class="modal-body modal-body-sm">' +
        '<div class="dlg-hdr">' +
          '<div class="dlg-hdr-title">' + (opts.title || 'Confirm') + '</div>' +
          '<button type="button" class="dlg-x" data-cn-cancel>&times;</button>' +
        '</div>' +
        '<div class="modal-body-stack">' +
          '<p class="txt-help m-0">' + (opts.message || 'Are you sure?') + '</p>' +
          detailHtml +
          checkboxHtml +
          checkboxesHtml +
        '</div>' +
        '<div class="modal-footer">' +
          '<button type="button" class="btn btn-ghost" data-cn-cancel>' + (opts.cancelText || 'Cancel') + '</button>' +
          '<button type="button" class="' + btnClass + '" data-cn-confirm>' + (opts.confirmText || 'Confirm') + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    function getCheckboxState(){
      var cb = ov.querySelector('[data-cn-checkbox]');
      return cb ? !!cb.checked : false;
    }
    function getMultiState(){
      var items = {}, selected = [];
      ov.querySelectorAll('[data-cn-multi]').forEach(function(cb){
        var idx = parseInt(cb.getAttribute('data-cn-multi'), 10);
        var def = opts.checkboxes[idx] || {};
        var id  = (def.id != null) ? def.id : idx;
        items[id] = !!cb.checked;
        if (cb.checked) selected.push(id);
      });
      return { items: items, selected: selected };
    }
    function close(ok){
      var checked = hasCheckbox ? getCheckboxState() : false;
      var multi   = hasCheckboxes ? getMultiState() : null;
      if (ov.parentNode) ov.parentNode.removeChild(ov);
      if (hasCheckboxes) { resolve({ ok: ok, items: multi.items, selected: multi.selected }); return; }
      resolve(hasCheckbox ? { ok: ok, checked: checked } : ok);
    }
    ov.querySelectorAll('[data-cn-cancel]').forEach(function(b){ b.onclick = function(){ close(false); }; });
    ov.querySelector('[data-cn-confirm]').onclick = function(){ close(true); };
    ov.addEventListener('click', function(e){ if (e.target === ov) close(false); });
  });
};

// ═══════════════════════════════════════════════════════════════════════
// showPrompt — styled replacement for the native browser prompt().
// Returns a Promise<string|null>: the entered text on confirm, or null
// when the user cancels. Mirrors showConfirm's modal-overlay-centered
// styling so the dialog feels like part of the app instead of dropping
// from the top of the viewport.
//
//   var reason = await showPrompt({
//     title: 'Decline application',
//     message: 'Reason for declining (optional):',
//     placeholder: 'e.g. duplicate submission',
//     confirmText: 'Decline',
//     danger: true,
//     multiline: true
//   });
//   if (reason === null) return; // cancelled
//
// Options:
//   title, message, placeholder, confirmText, cancelText — strings
//   danger    — boolean; red confirm button if true
//   multiline — boolean; renders a textarea instead of an input
//   required  — boolean; when true, confirm stays disabled until non-empty
//   value     — string; initial value (defaults to '')
// ═══════════════════════════════════════════════════════════════════════
window.showPrompt = function(opts) {
  opts = opts || {};
  return new Promise(function(resolve){
    var ov = document.createElement('div');
    ov.className = 'modal-overlay modal-overlay-centered modal-z-1100 is-open';
    var btnClass = opts.danger ? 'btn btn-danger' : 'btn btn-primary';
    var fieldId = 'showPrompt_' + Date.now();
    var field = opts.multiline
      ? '<textarea id="' + fieldId + '" rows="3" placeholder="' + (opts.placeholder || '') + '" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--border);border-radius:7px;font-size:13px;font-family:var(--sans);background:var(--surface);color:var(--text);resize:vertical;">' + (opts.value || '') + '</textarea>'
      : '<input id="' + fieldId + '" type="text" placeholder="' + (opts.placeholder || '') + '" value="' + (opts.value || '') + '" style="width:100%;box-sizing:border-box;padding:8px 10px;border:1px solid var(--border);border-radius:7px;font-size:13px;font-family:var(--sans);background:var(--surface);color:var(--text);"/>';
    // Optional checkbox under the field. When opts.checkbox is given, the dialog
    // resolves { text, checked } instead of the bare string (back-compatible:
    // callers that don't pass a checkbox still get a plain string).
    var checkboxHtml = (opts.checkbox && opts.checkbox.label)
      ? '<label style="display:flex;align-items:flex-start;gap:8px;margin-top:10px;font-size:13px;cursor:pointer;line-height:1.4;"><input type="checkbox" data-sp-checkbox' + (opts.checkbox.defaultChecked ? ' checked' : '') + ' style="margin-top:3px;flex-shrink:0;cursor:pointer;accent-color:var(--yellow);"/><span>' + opts.checkbox.label + '</span></label>'
      : '';
    ov.innerHTML =
      '<div class="modal-body modal-body-sm">' +
        '<div class="dlg-hdr">' +
          '<div class="dlg-hdr-title">' + (opts.title || 'Enter a value') + '</div>' +
          '<button type="button" class="dlg-x" data-cn-cancel>&times;</button>' +
        '</div>' +
        '<div class="modal-body-stack">' +
          (opts.message ? '<p class="txt-help m-0" style="margin-bottom:8px;">' + opts.message + '</p>' : '') +
          field + checkboxHtml +
        '</div>' +
        '<div class="modal-footer">' +
          '<button type="button" class="btn btn-ghost" data-cn-cancel>' + (opts.cancelText || 'Cancel') + '</button>' +
          '<button type="button" class="' + btnClass + '" data-cn-confirm>' + (opts.confirmText || 'Confirm') + '</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);
    var input = document.getElementById(fieldId);
    var confirmBtn = ov.querySelector('[data-cn-confirm]');
    function close(result){ if (ov.parentNode) ov.parentNode.removeChild(ov); resolve(result); }
    // For a required field, keep the confirm button ENABLED (always tappable)
    // and validate on click. Disabling it until the input fired an `input`
    // event left the button stuck greyed out on some touch devices (iPad), so
    // staff could type but never tap "Save" — see the arrears-note dialog.
    function submit(){
      var val = input ? input.value : '';
      if(opts.required && !String(val).trim()){
        if(input){ input.style.borderColor = 'var(--danger)'; input.focus(); }
        return;   // keep the dialog open until a value is entered
      }
      if(opts.checkbox && opts.checkbox.label){ var _cb = ov.querySelector('[data-sp-checkbox]'); close({ text: val, checked: _cb ? !!_cb.checked : false }); }
      else close(val);
    }
    if(input){
      input.addEventListener('input', function(){ if(input.style.borderColor) input.style.borderColor = ''; });
      // Enter submits on single-line input; Ctrl/Cmd-Enter submits on textarea.
      input.addEventListener('keydown', function(e){
        if(e.key === 'Enter' && (!opts.multiline || e.ctrlKey || e.metaKey)){ e.preventDefault(); submit(); }
      });
      setTimeout(function(){ input.focus(); }, 30);
    }
    ov.querySelectorAll('[data-cn-cancel]').forEach(function(b){ b.onclick = function(){ close(null); }; });
    confirmBtn.onclick = submit;
    ov.addEventListener('click', function(e){ if (e.target === ov) close(null); });
  });
};

// ═══════════════════════════════════════════════════════════════════════
// _compressBlobToJpeg — downscale + re-encode an image Blob to JPEG.
// Returns Promise<Blob|null> (null when the image can't be decoded — e.g.
// HEIC on a browser that can't render it). Used by the DocLibrary upload
// path's sibling logic and by the bulk "compress existing photos" sweep.
// The caller decides whether to keep the result (e.g. only if smaller).
// ═══════════════════════════════════════════════════════════════════════
window._compressBlobToJpeg = function(blob, maxEdge, quality){
  maxEdge = maxEdge || 2048;
  quality = (quality == null ? 0.8 : quality);
  return new Promise(function(resolve){
    try {
      if (!blob || typeof document === 'undefined' || !document.createElement) return resolve(null);
      var url = URL.createObjectURL(blob);
      var img = new Image();
      var done = false;
      var fin = function(v){ if (done) return; done = true; try { URL.revokeObjectURL(url); } catch(_e){} resolve(v); };
      img.onload = function(){
        try {
          var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
          if (!w || !h) return fin(null);
          var s = Math.min(1, maxEdge / Math.max(w, h));
          var tw = Math.max(1, Math.round(w * s)), th = Math.max(1, Math.round(h * s));
          var c = document.createElement('canvas');
          c.width = tw; c.height = th;
          var ctx = c.getContext('2d');
          if (!ctx) return fin(null);
          ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, tw, th);
          ctx.drawImage(img, 0, 0, tw, th);
          c.toBlob(function(b){ fin(b || null); }, 'image/jpeg', quality);
        } catch (_e) { fin(null); }
      };
      img.onerror = function(){ fin(null); };
      img.src = url;
    } catch (_e) { resolve(null); }
  });
};

// ═══════════════════════════════════════════════════════════════════════
// CLFN_PERMS — Authoritative role definitions and capability checks
// Single source of truth for all four app pages.
// Previously duplicated in housing.html, renos.html, finance.html,
// index.html — now lives here only.
// ═══════════════════════════════════════════════════════════════════════
(function initPerms(){

  // ── Authoritative role keys ───────────────────────────────────────────
  // Canonical values stored in staff.role. The DB was normalized to these
  // via the Phase A0 migration.
  var ROLES = Object.freeze({
    ED:         'ed',
    HM:         'housing_manager',
    HE_L2:      'housing_employee_l2',
    HE_L1:      'housing_employee_l1',
    // Maintenance crew. Executes approved renovation work: edits/completes
    // SOWs & work orders and updates progress. No application, approval,
    // finance, tenant-edit, or settings access. See approval-authority.js.
    FIELD_EMPLOYEE: 'field_employee',
    CFO:        'cfo',
    FINANCE_L1: 'finance_l1',
    // Cross-department admin tier — same authority as ED everywhere, no
    // forced department. See approval-authority.js can() for the inheritance.
    SUPER_USER: 'super_user'
  });

  // ── Legacy-name aliases ───────────────────────────────────────────────
  // Normalized at read-time so any pre-existing session tokens or cached
  // strings keep working.
  var LEGACY_ALIASES = Object.freeze({
    'employee':  ROLES.HE_L1,
    'staff':     ROLES.HE_L1,
    'hm':        ROLES.HM,
    'manager':   ROLES.HM,
    'finance':   ROLES.FINANCE_L1
  });

  // ── Human-readable labels (role switcher, badges, audit log) ──────────
  var ROLE_LABELS = Object.freeze({
    'ed':                   'Executive Director',
    'housing_manager':      'Housing Manager',
    'housing_employee_l2':  'Housing Employee L2',
    'housing_employee_l1':  'Housing Employee L1',
    'field_employee':       'Field Employee',
    'cfo':                  'CFO',
    'finance_l1':           'Finance Clerk L1',
    'super_user':           'Super User'
  });

  var VALID_KEYS = Object.freeze(Object.keys(ROLE_LABELS));

  // Short names (abbreviations) used on status badges, avatars and compact
  // labels ("Pending ED", "HM Approved"). Overridable per nation the same way
  // as the full titles: housing_settings.role_short -> NATION_CONFIG.role_short
  // -> these defaults.
  var ROLE_SHORTS = Object.freeze({
    'ed':                   'ED',
    'housing_manager':      'HM',
    'housing_employee_l2':  'HE-L2',
    'housing_employee_l1':  'HE-L1',
    'field_employee':       'FE',
    'cfo':                  'CFO',
    'finance_l1':           'FC',
    'super_user':           'SU'
  });

  // ── Core helpers ──────────────────────────────────────────────────────

  function normalizeRole(role){
    if(role == null) return null;
    var r = String(role).toLowerCase().trim();
    if(r in LEGACY_ALIASES) return LEGACY_ALIASES[r];
    return r;
  }

  function isValidRole(role){
    var r = normalizeRole(role);
    return VALID_KEYS.indexOf(r) !== -1;
  }

  function assertRole(role, caller){
    var r = normalizeRole(role);
    if(r == null) throw new Error('[permissions] '+(caller||'check')+': role is required');
    if(VALID_KEYS.indexOf(r) === -1){
      throw new Error('[permissions] '+(caller||'check')+': unknown role "'+role+'" (normalized to "'+r+'"). Valid: '+VALID_KEYS.join(', '));
    }
    return r;
  }

  // ── Overridable display labels ───────────────────────────────────────
  // Three-layer fallback for the human-readable role label:
  //   1. _appSettings.role_labels      — saved by ED via Settings → Nation
  //                                      → Position Names (per-tenant)
  //   2. NATION_CONFIG.role_labels     — build-time per-nation override
  //   3. ROLE_LABELS                   — system default
  // The role *key* itself is never overridden; only the display string changes.
  // ── Custom positions ────────────────────────────────────────────────
  // Nation-defined positions (e.g. "Director of Housing") stored in
  // housing_settings.custom_positions as [{key:'pos_…', title, short, base}].
  // Each is BUILT ON a base role: staff.role keeps the base role (data access,
  // RLS and every capability check), the position only changes the title and
  // the person's approvals. Keys always start with "pos_".
  var _BASE_ALLOWED = ['housing_manager','housing_employee_l2','housing_employee_l1','field_employee','cfo','finance_l1'];
  function customPositions(){
    var raw = (window._appSettings && window._appSettings.custom_positions) || [];
    if (typeof raw === 'string') { try { raw = JSON.parse(raw); } catch(e){ raw = []; } }
    if (!Array.isArray(raw)) return [];
    return raw.filter(function(p){
      return p && typeof p.key === 'string' && p.key.indexOf('pos_') === 0
          && p.title && _BASE_ALLOWED.indexOf(p.base) !== -1;
    });
  }
  function customPosition(key){
    if (!key || String(key).indexOf('pos_') !== 0) return null;
    var list = customPositions();
    for (var i = 0; i < list.length; i++) if (list[i].key === key) return list[i];
    return null;
  }
  function isCustomPosition(key){ return !!customPosition(key); }
  // The signed-in person's custom position, when it is valid and active:
  // defined, built on their actual base role, and not overridden by "view as".
  function sessionPosition(){
    var key = window.currentPosition || (window.HOUSING_SESSION && window.HOUSING_SESSION.position) || null;
    if (!key || window._viewAsRole) return null;
    var def = customPosition(key);
    if (!def) return null;
    var real = normalizeRole(window._realRole || window.currentRole || '');
    return (def.base === real) ? def : null;
  }

  function roleLabel(role){
    var _cp = customPosition(role);
    if (_cp) return _cp.title;
    var r = normalizeRole(role);
    var db = (window._appSettings && window._appSettings.role_labels) || null;
    if (db && r && db[r]) return db[r];
    var natCfg = (window.NATION_CONFIG && window.NATION_CONFIG.role_labels) || null;
    if (natCfg && r && natCfg[r]) return natCfg[r];
    return ROLE_LABELS[r] || String(role||'');
  }

  // Short name for a position (badges / avatars). Same 3-layer fallback.
  function roleShort(role){
    var _cp = customPosition(role);
    if (_cp) return _cp.short || String(_cp.title).split(/\s+/).map(function(w){ return w.charAt(0); }).join('').toUpperCase().slice(0, 8);
    var r = normalizeRole(role);
    var db = (window._appSettings && window._appSettings.role_short) || null;
    if (db && r && db[r]) return db[r];
    var natCfg = (window.NATION_CONFIG && window.NATION_CONFIG.role_short) || null;
    if (natCfg && r && natCfg[r]) return natCfg[r];
    return ROLE_SHORTS[r] || String(role||'').toUpperCase();
  }

  // Template tokens for every position: {edTitle, edShort, hmTitle, hmShort,
  // ...}. Used by notification templates and document generators so a
  // renamed position flows into emails, texts and PDFs.
  var _TOKEN_PREFIX = { ed:'ed', housing_manager:'hm', housing_employee_l2:'hel2', housing_employee_l1:'hel1', field_employee:'fe', cfo:'cfo', finance_l1:'fc', super_user:'su' };
  function positionTokens(){
    var out = {};
    Object.keys(_TOKEN_PREFIX).forEach(function(k){
      out[_TOKEN_PREFIX[k] + 'Title'] = roleLabel(k);
      out[_TOKEN_PREFIX[k] + 'Short'] = roleShort(k);
    });
    return out;
  }

  // ── Effective vs. real role ───────────────────────────────────────────
  // effectiveRole: the role the app is currently acting as (honors view-as).
  // realRole:      the actual authenticated user's role — used for override
  //                authority (only the real ED can unlock a completed SOW,
  //                regardless of which role they're previewing as).
  function effectiveRole(){
    return normalizeRole(window._viewAsRole || window.currentRole || null);
  }
  function realRole(){
    return normalizeRole(window._realRole || window.currentRole || null);
  }

  // ── Module-level access gates ─────────────────────────────────────────
  function hasHousingAccess(role){
    var r = assertRole(role, 'hasHousingAccess');
    return r === ROLES.ED || r === ROLES.HM || r === ROLES.HE_L2 || r === ROLES.HE_L1
        || r === ROLES.FIELD_EMPLOYEE || r === ROLES.SUPER_USER;
  }

  function hasFinanceAccess(role){
    var r = assertRole(role, 'hasFinanceAccess');
    return r === ROLES.ED || r === ROLES.HM || r === ROLES.HE_L2
        || r === ROLES.CFO || r === ROLES.FINANCE_L1
        || r === ROLES.SUPER_USER;
  }

  // ── Housing-app capabilities ──────────────────────────────────────────

  function canCreateApp(role){
    var r = assertRole(role, 'canCreateApp');
    // Field Employees (maintenance crew) have housing access for renovations
    // but never create or touch applications.
    if(r === ROLES.FIELD_EMPLOYEE) return false;
    return hasHousingAccess(r);
  }

  // Super User inherits ED's authority everywhere. _isEdTier centralises
  // the check so callers don't have to enumerate both keys.
  function _isEdTier(r) { return r === ROLES.ED || r === ROLES.SUPER_USER; }

  function canEditApp(role, opts){
    var r = assertRole(role, 'canEditApp');
    if(_isEdTier(r) || r === ROLES.HM || r === ROLES.HE_L2) return true;
    if(r === ROLES.HE_L1){
      if(!opts) return false;
      var isOwner = (opts.ownerRole === r) || (opts.ownerName && opts.ownerName === opts.currentUserName);
      var isDraft = !opts.status || opts.status === 'draft';
      return !!(isOwner && isDraft);
    }
    return false;
  }

  function canEditSow(role, sowStatus){
    var r = assertRole(role, 'canEditSow');
    if(!hasHousingAccess(r)) return false;
    if(sowStatus === 'completed') return _isEdTier(realRole());
    if(r === ROLES.HE_L1) return false;
    return true;
  }

  function canEditProgressForUnit(role, unitHasCompletedSow){
    var r = assertRole(role, 'canEditProgressForUnit');
    if(!hasHousingAccess(r)) return false;
    if(r === ROLES.HE_L1) return false;
    if(unitHasCompletedSow) return _isEdTier(realRole());
    return true;
  }

  // ── Approval authority ────────────────────────────────────────────────
  function canApproveSowHm(role){
    var r = assertRole(role, 'canApproveSowHm');
    return r === ROLES.HM || _isEdTier(r);
  }
  function canApproveSowEd(role){
    var r = assertRole(role, 'canApproveSowEd');
    return _isEdTier(r);
  }
  function canMarkSowComplete(role){
    var r = assertRole(role, 'canMarkSowComplete');
    // Field Employees execute the work, so they close out (complete) work
    // orders. Authorizing/approving a SOW stays with HM/ED.
    return _isEdTier(r) || r === ROLES.HM || r === ROLES.FIELD_EMPLOYEE;
  }
  function canReopenSow(role){
    var r = assertRole(role, 'canReopenSow');
    return _isEdTier(r);
  }

  // ── Role switcher (ED & Super User "view as") ────────────────────────
  function getViewAsOptions(role){
    var r = assertRole(role, 'getViewAsOptions');
    if(!_isEdTier(r)) return [];
    // Super User and ED see every OTHER role in their view-as picker. Skip
    // your own role so the dropdown doesn't include a no-op option.
    return VALID_KEYS.filter(function(k){ return k !== r; });
  }

  // Expose immutable API.
  window.CLFN_PERMS = Object.freeze({
    ROLES:                  ROLES,
    ROLE_LABELS:            ROLE_LABELS,
    normalizeRole:          normalizeRole,
    isValidRole:            isValidRole,
    assertRole:             assertRole,
    roleLabel:              roleLabel,
    roleShort:              roleShort,
    customPositions:        customPositions,
    customPosition:         customPosition,
    isCustomPosition:       isCustomPosition,
    sessionPosition:        sessionPosition,
    BASE_ROLES_FOR_POSITIONS: _BASE_ALLOWED,
    positionTokens:         positionTokens,
    ROLE_SHORTS:            ROLE_SHORTS,
    effectiveRole:          effectiveRole,
    realRole:               realRole,
    hasHousingAccess:       hasHousingAccess,
    hasFinanceAccess:       hasFinanceAccess,
    canCreateApp:           canCreateApp,
    canEditApp:             canEditApp,
    canEditSow:             canEditSow,
    canEditProgressForUnit: canEditProgressForUnit,
    canApproveSowHm:        canApproveSowHm,
    canApproveSowEd:        canApproveSowEd,
    canMarkSowComplete:     canMarkSowComplete,
    canReopenSow:           canReopenSow,
    getViewAsOptions:       getViewAsOptions
  });

  // ── posify(): translate default position names in any text ─────────────
  // Rewrites the BUILT-IN titles / short names ("Executive Director", "ED",
  // "Housing Manager", "HM", …) to the nation's configured ones. A no-op
  // until a position is actually renamed. Used by the on-screen translator
  // (shared-ui.js), PDF generation (jsPDF hook below), print windows, and
  // outgoing email / text messages, so a rename reaches every surface without
  // touching each call site. Single-pass alternation, so a new name that
  // contains an old one can't be re-expanded.
  var _POS_ALIASES = {
    'ed':                  ['Executive Director'],
    'housing_manager':     ['Housing Manager'],
    'housing_employee_l2': ['Housing Employee L2'],
    'housing_employee_l1': ['Housing Employee L1'],
    'field_employee':      ['Field Employee'],
    'cfo':                 ['CFO'],
    'finance_l1':          ['Finance Clerk L1', 'Finance Clerk'],
    'super_user':          ['Super User']
  };
  var _posCache = { sig: null, re: null, map: null };
  function _posEsc(x){ return String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
  function _posState(){
    var sig = JSON.stringify([
      (window._appSettings && window._appSettings.role_labels) || {},
      (window._appSettings && window._appSettings.role_short)  || {},
      (window.NATION_CONFIG && window.NATION_CONFIG.role_labels) || {},
      (window.NATION_CONFIG && window.NATION_CONFIG.role_short)  || {}
    ]);
    if (sig === _posCache.sig) return _posCache;
    var map = {}, keys = [];
    var titleDefaults = {};
    Object.keys(_POS_ALIASES).forEach(function(k){ _POS_ALIASES[k].forEach(function(a){ titleDefaults[a] = true; }); });
    Object.keys(_POS_ALIASES).forEach(function(k){
      var t = roleLabel(k);
      // Only map a position whose title was actually renamed (aliases such as
      // the bare "Finance Clerk" must not be rewritten to the default title).
      if (t && t !== ROLE_LABELS[k]) {
        _POS_ALIASES[k].forEach(function(a){ if (t !== a) { map[a] = t; keys.push(a); } });
      }
      var defS = ROLE_SHORTS[k], sh = roleShort(k);
      // A short name equal to a default TITLE (e.g. "CFO") is handled by the
      // title mapping above, so it isn't mapped twice.
      if (defS && sh && sh !== defS && !titleDefaults[defS] && !map[defS]) { map[defS] = sh; keys.push(defS); }
    });
    keys.sort(function(a, b){ return b.length - a.length; });
    _posCache = {
      sig: sig,
      map: map,
      re: keys.length ? new RegExp('(^|[^A-Za-z0-9_-])(' + keys.map(_posEsc).join('|') + ')(?![A-Za-z0-9_])', 'g') : null
    };
    return _posCache;
  }
  function posify(s){
    if (typeof s !== 'string' || !s) return s;
    var st = _posState();
    if (!st.re) return s;
    st.re.lastIndex = 0;
    return s.replace(st.re, function(m, pre, word, offset, whole){
      var rep = st.map[word] || word;
      // Idempotent: leave text that already reads as the new name (a new
      // title may contain the old one, e.g. "Executive Director of Housing").
      var at = offset + pre.length;
      if (whole.substr(at, rep.length) === rep) return m;
      return pre + rep;
    });
  }
  // True when at least one position has been renamed (posify is active).
  function posifyActive(){ return !!_posState().re; }

  // Convenience globals for display code: the nation's configured position
  // title / short name. Always use these (never a literal "Executive
  // Director" / "ED") so Settings -> Nation -> Position names flows through.
  window.posTitle = function(role){ return roleLabel(role); };
  window.posShort = function(role){ return roleShort(role); };
  window.posify = posify;
  window.posifyActive = posifyActive;
})();

// ── Signature pad sizing / export / PDF placement (iPad audit P1) ─────────
// Pads are declared with a fixed bitmap (e.g. width="400" height="70") but
// shown at width:100%, so the bitmap was stretched on screen and the saved
// mark came out squashed (lease initials ~36% narrower on iPad). These three
// helpers fix that end to end; every pad + PDF generator routes through them.
//
// sigFitPad(canvas)  — size the bitmap to its on-screen size x devicePixelRatio
//   (crisp on Retina, 1:1 aspect). Only touches a pad with no ink, so it can
//   never wipe a mark; call it at the start of a stroke or before a restore.
function _sigHasInk(canvas) {
  try {
    var d = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    for (var i = 3; i < d.length; i += 4) { if (d[i] > 0) return true; }
  } catch (e) {}
  return false;
}
window.sigFitPad = function(canvas) {
  if (!canvas || !canvas.getBoundingClientRect) return false;
  var r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return false;              // hidden: size later
  var dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1), 3);
  var tw = Math.round(r.width * dpr), th = Math.round(r.height * dpr);
  if (canvas.width === tw && canvas.height === th) return false;
  if (_sigHasInk(canvas)) return false;                 // never wipe a mark
  canvas.width = tw; canvas.height = th;                // resets the context
  return true;
};
// sigExportPng(canvas) — PNG of just the inked area (plus a margin), so the
//   saved image has the mark's true shape. A blank pad returns the plain
//   toDataURL() exactly as before.
window.sigExportPng = function(canvas) {
  if (!canvas) return '';
  var W = canvas.width, H = canvas.height, d;
  try { d = canvas.getContext('2d').getImageData(0, 0, W, H).data; }
  catch (e) { try { return canvas.toDataURL('image/png'); } catch (e2) { return ''; } }
  var minX = W, minY = H, maxX = -1, maxY = -1;
  for (var y = 0; y < H; y++) {
    for (var x = 0; x < W; x++) {
      if (d[(y * W + x) * 4 + 3] > 0) {
        if (x < minX) minX = x; if (x > maxX) maxX = x;
        if (y < minY) minY = y; if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) return canvas.toDataURL('image/png');
  // Keep a dot or a short flick from being blown up to fill a PDF box: the
  // crop is at least half the pad's height tall, and at least as wide.
  var bh = maxY - minY + 1, bw = maxX - minX + 1;
  var minH = Math.round(H * 0.5);
  if (bh < minH) { var gy = minH - bh; minY -= Math.floor(gy / 2); maxY += Math.ceil(gy / 2); bh = minH; }
  if (bw < bh) { var gx = bh - bw; minX -= Math.floor(gx / 2); maxX += Math.ceil(gx / 2); bw = bh; }
  var pad = Math.max(2, Math.round(bh * 0.08));
  var sx = minX - pad, sy = minY - pad, sw = bw + 2 * pad, sh = bh + 2 * pad;
  var out = document.createElement('canvas');
  out.width = sw; out.height = sh;
  out.getContext('2d').drawImage(canvas, sx, sy, sw, sh, 0, 0, sw, sh);
  return out.toDataURL('image/png');
};
// sigDrawFit(ctx, img, w, h) — draw a saved signature image into a w x h area
//   without stretching it (left-aligned, vertically centred).
window.sigDrawFit = function(ctx, img, w, h) {
  var iw = img.naturalWidth || img.width, ih = img.naturalHeight || img.height;
  if (!iw || !ih) { ctx.drawImage(img, 0, 0, w, h); return; }
  var s = Math.min(w / iw, h / ih), dw = iw * s, dh = ih * s;
  ctx.drawImage(img, 0, (h - dh) / 2, dw, dh);
};
// pdfAddSig(doc, data, x, y, w, h) — jsPDF addImage that fits the signature
//   inside the w x h box keeping its shape: left-aligned, sitting on the
//   bottom of the box (the signature line). Falls back to a plain addImage.
window.pdfAddSig = function(doc, data, x, y, w, h) {
  try {
    var p = doc.getImageProperties(data);
    if (p && p.width && p.height) {
      var s = Math.min(w / p.width, h / p.height), dw = p.width * s, dh = p.height * s;
      doc.addImage(data, 'PNG', x, y + (h - dh), dw, dh);
      return;
    }
  } catch (e) {}
  doc.addImage(data, 'PNG', x, y, w, h);
};

// \u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
// SHARED SIGNATURE WIDGET FACTORY (Phase F3B — shared JS, v1)
// Single entry point: window.SigWidget.create(mountEl, opts)
// Produces a 3-tab signature widget (Draw / Type / Wet-or-E-Sign) and
// returns a controller with methods: getDataURL(), clear(), getMeta(),
// lock(), unlock(), isSigned().
//
// This factory is intentionally self-contained with ZERO external
// dependencies (no jQuery, no getData, no toast) so that when Phase C
// refactor introduces /shared.js, this block can be moved verbatim.
// CSS lives in shared.css under the .sigw-* namespace.
//
// Consumers in this file: initVoucherSigs() (voucher modal).
// Consumers elsewhere (housing.html, etc.) can adopt this factory too.
// \u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
window.SigWidget = (function(){
  'use strict';

  // Render a single typed name into an offscreen canvas so we can produce
  // a consistent data URL regardless of which tab the user signed on.
  function _renderTypedToDataURL(name, width, height) {
    var c = document.createElement('canvas');
    c.width = width || 600; c.height = height || 90;
    var ctx = c.getContext('2d');
    ctx.fillStyle = '#111';
    ctx.font = 'italic 34px Georgia, serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(name || '', 12, c.height/2);
    return c.toDataURL('image/png');
  }

  function create(mountEl, opts) {
    opts = opts || {};
    var id = opts.id || ('sigw_' + Math.random().toString(36).slice(2,9));
    var height = opts.height || 90;
    var allowTabs = opts.tabs || ['draw','type','wet'];
    var labelDraw = opts.labelDraw || '\u270F\uFE0F Draw';
    var labelType = opts.labelType || '\u2328\uFE0F Type';
    var labelWet  = opts.labelWet  || '\uD83D\uDD8A Wet / E-Sign';

    // Build DOM
    var root = document.createElement('div');
    root.className = 'sigw';
    root.dataset.sigwId = id;

    var tabs = document.createElement('div');
    tabs.className = 'sigw-tabs';

    var panels = {};
    var tabBtns = {};

    function makeTab(key, label) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'sigw-tab';
      b.dataset.tab = key;
      b.textContent = label;
      b.onclick = function(){ setMethod(key); };
      tabs.appendChild(b);
      tabBtns[key] = b;
    }

    if (allowTabs.indexOf('draw') >= 0) makeTab('draw', labelDraw);
    if (allowTabs.indexOf('type') >= 0) makeTab('type', labelType);
    if (allowTabs.indexOf('wet')  >= 0) makeTab('wet',  labelWet);

    root.appendChild(tabs);

    // ── Draw panel ──
    var drawPanel, canvas, drawCtx;
    if (allowTabs.indexOf('draw') >= 0) {
      drawPanel = document.createElement('div');
      drawPanel.className = 'sigw-panel';
      drawPanel.dataset.panel = 'draw';
      canvas = document.createElement('canvas');
      canvas.className = 'sigw-canvas';
      canvas.width = 700; canvas.height = height;
      canvas.style.height = height + 'px';
      drawPanel.appendChild(canvas);
      var footer = document.createElement('div');
      footer.className = 'sigw-canvas-footer';
      var hint = document.createElement('span');
      hint.className = 'sigw-hint';
      hint.textContent = 'Sign with finger or mouse';
      var clearBtn = document.createElement('button');
      clearBtn.type = 'button';
      clearBtn.className = 'sigw-clear';
      clearBtn.textContent = 'Clear';
      clearBtn.onclick = function(){ clear(); };
      footer.appendChild(hint);
      footer.appendChild(clearBtn);
      drawPanel.appendChild(footer);
      root.appendChild(drawPanel);
      panels.draw = drawPanel;

      drawCtx = canvas.getContext('2d', { willReadFrequently: true });
      drawCtx.strokeStyle = '#111';
      drawCtx.lineWidth = 2;
      drawCtx.lineCap = 'round';
      drawCtx.lineJoin = 'round';

      // Pointer handling (covers mouse + touch via pointer events where available)
      var drawing = false, lastX = 0, lastY = 0, _locked = false;
      var _tt = window.sigTouchTracker();   // one touch per stroke; palm rejection (P7)
      function pos(src){   // src: a Touch or a mouse event
        var rect = canvas.getBoundingClientRect();
        var sx = canvas.width / rect.width, sy = canvas.height / rect.height;
        return { x:(src.clientX - rect.left) * sx, y:(src.clientY - rect.top) * sy };
      }
      function start(ev){
        if(_locked)return; ev.preventDefault();
        var src = ev;
        if (ev.touches) { src = _tt.start(ev); if (!src) return; }
        // Bitmap -> on-screen size before the first stroke (see sigFitPad);
        // resizing resets the context, so re-apply the pen each time.
        var pen = drawCtx.strokeStyle;
        window.sigFitPad(canvas);
        var r = canvas.getBoundingClientRect();
        drawCtx.strokeStyle = pen; drawCtx.lineCap = 'round'; drawCtx.lineJoin = 'round';
        drawCtx.lineWidth = 2.4 * (r.width ? canvas.width / r.width : 1);
        drawing = true; var p = pos(src); lastX = p.x; lastY = p.y;
      }
      function move(ev){
        if(!drawing||_locked)return; ev.preventDefault();
        var src = ev.touches ? _tt.find(ev.touches) : ev;
        if (!src) return;   // not the touch that started this stroke
        var p = pos(src); drawCtx.beginPath(); drawCtx.moveTo(lastX,lastY); drawCtx.lineTo(p.x,p.y); drawCtx.stroke(); lastX=p.x; lastY=p.y; _updateSignedState();
      }
      function end(ev){
        if (ev && ev.changedTouches && !_tt.end(ev)) return;   // a palm/other finger lifted
        drawing = false;
      }
      canvas.addEventListener('mousedown', start);
      canvas.addEventListener('mousemove', move);
      canvas.addEventListener('mouseup', end);
      canvas.addEventListener('mouseleave', end);
      canvas.addEventListener('touchstart', start, {passive:false});
      canvas.addEventListener('touchmove', move, {passive:false});
      canvas.addEventListener('touchend', end);
      canvas.addEventListener('touchcancel', end);
      root._setDrawLocked = function(v){ _locked = !!v; };
    }

    // ── Type panel ──
    var typeInput;
    if (allowTabs.indexOf('type') >= 0) {
      var typePanel = document.createElement('div');
      typePanel.className = 'sigw-panel';
      typePanel.dataset.panel = 'type';
      typePanel.hidden = true;
      var pad = document.createElement('div');
      pad.className = 'sigw-type-pad';
      typeInput = document.createElement('input');
      typeInput.type = 'text';
      typeInput.className = 'sigw-type-input';
      typeInput.placeholder = 'Type full legal name';
      typeInput.addEventListener('input', _updateSignedState);
      var note = document.createElement('div');
      note.className = 'sigw-type-note';
      note.textContent = 'Typing your name constitutes a legal electronic signature';
      pad.appendChild(typeInput);
      pad.appendChild(note);
      typePanel.appendChild(pad);
      root.appendChild(typePanel);
      panels.type = typePanel;
    }

    // ── Wet panel ──
    var wetInput;
    if (allowTabs.indexOf('wet') >= 0) {
      var wetPanel = document.createElement('div');
      wetPanel.className = 'sigw-panel';
      wetPanel.dataset.panel = 'wet';
      wetPanel.hidden = true;
      var wpad = document.createElement('div');
      wpad.className = 'sigw-wet-pad';
      var wnote = document.createElement('div');
      wnote.className = 'sigw-wet-note';
      wnote.textContent = 'Print this form for a wet signature, or send via DocuSign / Adobe Sign and attach the signed copy.';
      wetInput = document.createElement('input');
      wetInput.type = 'text';
      wetInput.className = 'sigw-wet-input';
      wetInput.placeholder = 'Reference # or e-sign envelope ID (optional)';
      wetInput.addEventListener('input', _updateSignedState);
      wpad.appendChild(wnote);
      wpad.appendChild(wetInput);
      wetPanel.appendChild(wpad);
      root.appendChild(wetPanel);
      panels.wet = wetPanel;
    }

    // Mount
    if (mountEl && mountEl.appendChild) mountEl.appendChild(root);

    // ── Controller state ──
    var currentMethod = allowTabs[0] || 'draw';
    var locked = false;

    function setMethod(method) {
      if (locked) return;
      if (!panels[method]) return;
      currentMethod = method;
      Object.keys(panels).forEach(function(k){
        panels[k].hidden = (k !== method);
        tabBtns[k].classList.toggle('is-active', k === method);
      });
      _updateSignedState();
    }

    function isSigned() {
      if (currentMethod === 'draw' && canvas) {
        try {
          var data = drawCtx.getImageData(0,0,canvas.width,canvas.height).data;
          for (var i = 3; i < data.length; i += 4) if (data[i] > 0) return true;
          return false;
        } catch(e) { return false; }
      }
      if (currentMethod === 'type' && typeInput) return typeInput.value.trim().length > 0;
      if (currentMethod === 'wet'  && wetInput)  return wetInput.value.trim().length > 0;
      return false;
    }

    function _updateSignedState() {
      root.classList.toggle('is-signed', isSigned());
    }

    function getDataURL() {
      // Returns a PNG data URL regardless of method, so downstream print /
      // email code can just slot an <img src=...>.
      if (currentMethod === 'draw' && canvas) {
        return isSigned() ? window.sigExportPng(canvas) : '';
      }
      if (currentMethod === 'type' && typeInput) {
        var v = typeInput.value.trim();
        return v ? _renderTypedToDataURL(v, 700, height) : '';
      }
      // Wet / external e-sign doesn't produce a pixel signature in-app;
      // return empty data URL and caller should use getMeta() for the ref.
      return '';
    }

    function getMeta() {
      return {
        method: currentMethod,
        typedName: typeInput ? typeInput.value.trim() : '',
        wetRef:    wetInput  ? wetInput.value.trim()  : '',
        signed:    isSigned()
      };
    }

    function clear() {
      if (locked) return;
      if (canvas && drawCtx) drawCtx.clearRect(0, 0, canvas.width, canvas.height);
      if (typeInput) typeInput.value = '';
      if (wetInput)  wetInput.value  = '';
      _updateSignedState();
    }

    function lock() {
      locked = true;
      if (root._setDrawLocked) root._setDrawLocked(true);
      if (typeInput) typeInput.disabled = true;
      if (wetInput)  wetInput.disabled  = true;
      Object.keys(tabBtns).forEach(function(k){ tabBtns[k].disabled = true; });
    }

    function unlock() {
      locked = false;
      if (root._setDrawLocked) root._setDrawLocked(false);
      if (typeInput) typeInput.disabled = false;
      if (wetInput)  wetInput.disabled  = false;
      Object.keys(tabBtns).forEach(function(k){ tabBtns[k].disabled = false; });
    }

    // Initialize default tab
    setMethod(currentMethod);

    return {
      id: id,
      root: root,
      setMethod: setMethod,
      getDataURL: getDataURL,
      getMeta: getMeta,
      clear: clear,
      lock: lock,
      unlock: unlock,
      isSigned: isSigned
    };
  }

  // ── createPair ──────────────────────────────────────────────────────
  // Bundles two SigWidgets with a shared Yes/No presence toggle.
  // Everything consumer-specific (CURRENT_USER, role-validation copy,
  // label strings) is passed through opts — the factory just applies.
  //
  // opts shape:
  //   toggleMount: HTMLElement          (required) where to render toggle
  //   toggleLabel: '...'                label next to toggle (default 'Customer Present?')
  //   initialMode: 'yes' | 'no'         default 'yes'
  //   modes: { yes: {...}, no: {...} }  (required) see below
  //   leftNameInput, leftNameNote,      (optional) DOM refs for auto-fill + notes
  //   rightNameInput, rightNameNote,
  //   widgetOpts: {...}                 passed to each create()
  //   onChange: function(mode)          fired after a mode change
  //
  // modes[k] shape:
  //   yesButtonText, noButtonText       button labels (only consulted on 'yes')
  //   description                       subtitle shown next to toggle
  //   left:  { title, sub, nameAuto, nameNote, nameNoteKind }
  //   right: { title, sub, nameAuto, nameNote, nameNoteKind }
  //     nameNoteKind: 'success' | 'warning' | 'danger' | '' (default)
  //
  // Returns:
  //   left, right                       the two controllers
  //   setMode(m), getMode()
  //   lock(), unlock(), isLocked()
  //   isBothSigned()
  //   getDataURLs()  -> {left, right}
  //   root                              the toggle element (for styling)
  function createPair(mountLeft, mountRight, opts) {
    opts = opts || {};
    if (!opts.modes || !opts.modes.yes || !opts.modes.no) {
      throw new Error('SigWidget.createPair: opts.modes.{yes,no} required');
    }
    var widgetOpts = opts.widgetOpts || {};

    // Build the two widgets first so we can reach them from the toggle
    var leftW  = create(mountLeft,  widgetOpts);
    var rightW = create(mountRight, widgetOpts);

    // Build the toggle strip
    var tmount = opts.toggleMount;
    var toggleEl = document.createElement('div');
    toggleEl.className = 'sigw-presence';
    var label = document.createElement('span');
    label.className = 'sigw-presence-label';
    label.textContent = opts.toggleLabel || 'Customer Present?';
    var btnGroup = document.createElement('div');
    btnGroup.className = 'sigw-presence-btns';
    var yesBtn = document.createElement('button');
    yesBtn.type = 'button';
    yesBtn.className = 'sigw-presence-btn';
    yesBtn.textContent = (opts.modes.yes.yesButtonText) || '\u2713 Yes';
    var noBtn = document.createElement('button');
    noBtn.type = 'button';
    noBtn.className = 'sigw-presence-btn';
    noBtn.textContent = (opts.modes.yes.noButtonText) || 'No';
    btnGroup.appendChild(yesBtn);
    btnGroup.appendChild(noBtn);
    var desc = document.createElement('span');
    desc.className = 'sigw-presence-desc';
    toggleEl.appendChild(label);
    toggleEl.appendChild(btnGroup);
    toggleEl.appendChild(desc);
    if (tmount && tmount.appendChild) tmount.appendChild(toggleEl);

    var currentMode = opts.initialMode || 'yes';
    var locked = false;

    function _applyNote(el, text, kind) {
      if (!el) return;
      el.textContent = text || '';
      var c = 'var(--muted)';
      if (kind === 'success') c = 'var(--success)';
      else if (kind === 'warning' || kind === 'danger') c = 'var(--danger)';
      el.style.color = c;
    }

    function _applyPadLabels(side, cfg) {
      // side: 'left' | 'right'; cfg: {title, sub, nameAuto, nameNote, nameNoteKind}
      if (!cfg) return;
      var titleEl = opts[side + 'TitleEl'];
      var subEl   = opts[side + 'SubEl'];
      var nameEl  = opts[side + 'NameInput'];
      var noteEl  = opts[side + 'NameNote'];
      if (titleEl && cfg.title != null) titleEl.innerHTML  = cfg.title;
      if (subEl   && cfg.sub   != null) subEl.textContent  = cfg.sub;
      if (nameEl  && cfg.nameAuto != null && !locked) nameEl.value = cfg.nameAuto;
      if (noteEl) _applyNote(noteEl, cfg.nameNote || '', cfg.nameNoteKind || '');
    }

    function setMode(m) {
      if (locked) return;
      if (m !== 'yes' && m !== 'no') return;
      currentMode = m;
      var modeCfg = opts.modes[m];
      // Update button visuals
      yesBtn.classList.toggle('is-active', m === 'yes');
      noBtn.classList.toggle('is-active',  m === 'no');
      // Update description
      desc.textContent = modeCfg.description || '';
      // Apply labels + name inputs + notes
      _applyPadLabels('left',  modeCfg.left);
      _applyPadLabels('right', modeCfg.right);
      // Clear pads on switch
      leftW.clear();
      rightW.clear();
      if (typeof opts.onChange === 'function') opts.onChange(m);
    }

    yesBtn.onclick = function(){ setMode('yes'); };
    noBtn.onclick  = function(){ setMode('no');  };

    // Initial application
    setMode(currentMode);

    function lock() {
      locked = true;
      leftW.lock(); rightW.lock();
      yesBtn.disabled = true; noBtn.disabled = true;
    }
    function unlock() {
      locked = false;
      leftW.unlock(); rightW.unlock();
      yesBtn.disabled = false; noBtn.disabled = false;
    }
    function isBothSigned() { return leftW.isSigned() && rightW.isSigned(); }
    function getDataURLs() { return { left: leftW.getDataURL(), right: rightW.getDataURL() }; }

    return {
      left: leftW,
      right: rightW,
      root: toggleEl,
      setMode: setMode,
      getMode: function(){ return currentMode; },
      lock: lock,
      unlock: unlock,
      isLocked: function(){ return locked; },
      isBothSigned: isBothSigned,
      getDataURLs: getDataURLs
    };
  }

  return { create: create, createPair: createPair };
})();


// \u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
// SHARED DOCUMENT LIBRARY FACTORY (Phase F3B — shared JS, v2)
//
// Single entry point: window.DocLibrary.create(mountEl, opts)
// Produces an upload + list + delete UI for per-entity document storage.
// Storage backend: Supabase Storage bucket (path-scoped per entity).
// Metadata backend: audit-log row with `detail` JSON (category lives here
// in v1; will move to its own column in Phase F3C).
//
// Designed zero-dependency: no jQuery, no getData(), no toast(), no
// window.NATION_CONFIG reads inside the factory. Everything is passed via
// opts so the factory can be lifted verbatim into /shared.js in Phase C.
//
// Opts (all in window.DocLibrary.create(mountEl, opts)):
//   REQUIRED:
//     entityType, entityId, pathPrefix, supabaseUrl, supabaseAnon,
//     storageBucket
//   OPTIONAL:
//     auditTable       default 'housing_audit_log'
//     categories       array of {key,label,icon?}; default [{Other}]
//     getActor         function returning the actor string for audit rows
//     getAuthToken     function returning a bearer token override
//     readOnly         hides upload + delete controls
//     maxSizeMB        per-file upload cap, default 25
//     onChange         (action, file) => void — hook for external refresh
//     customLoader     async () => files[] — replaces default audit-log
//                      fetch. Files must have {path,name,size?,type?,
//                      category?,addedAt?,addedBy?}; extra fields are
//                      preserved on the file object and reach customDelete.
//                      Use when files come from a non-audit-log source
//                      (e.g. app_documents table + storage listing).
//     customDelete     async (file) => void — replaces default storage +
//                      tombstone delete flow. Receives the full file
//                      object from customLoader; should return a Promise
//                      that resolves after the delete is committed.
//
// Uses existing shared styles: std-table-card, std-table, tic-hist-chip,
// plus a few doclib-* classes added to shared.css for upload area.
// \u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550\u2550
window.DocLibrary = (function(){
  'use strict';

  // ── Helpers ──────────────────────────────────────────────────────────
  function _fmtBytes(b) {
    if (b == null || isNaN(b)) return '\u2014';
    if (b < 1024) return b + ' B';
    if (b < 1024*1024) return (b/1024).toFixed(0) + ' KB';
    return (b/1024/1024).toFixed(1) + ' MB';
  }
  function _safeName(n) { return String(n || 'file').replace(/[^a-zA-Z0-9._-]/g, '_'); }
  function _iconForType(mime) {
    mime = (mime||'').toLowerCase();
    if (mime.indexOf('pdf') >= 0) return '\uD83D\uDCC4';
    if (mime.indexOf('image') >= 0) return '\uD83D\uDDBC\uFE0F';
    if (mime.indexOf('word') >= 0 || mime.indexOf('officedocument') >= 0) return '\uD83D\uDCDD';
    if (mime.indexOf('sheet') >= 0 || mime.indexOf('excel') >= 0) return '\uD83D\uDCCA';
    return '\uD83D\uDCCE';
  }
  function _escAttr(s) { return String(s||'').replace(/"/g,'&quot;').replace(/'/g,'&#39;'); }
  function _escHtml(s) {
    return String(s||'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  }

  // ── Network layer ────────────────────────────────────────────────────
  // All calls use raw fetch() + REST/Storage endpoints. No supabase-js.
  function _storageHeaders(opts) {
    var tok = (typeof opts.getAuthToken === 'function' && opts.getAuthToken()) || opts.supabaseAnon;
    return { 'apikey': opts.supabaseAnon, 'Authorization': 'Bearer ' + tok };
  }
  function _restHeaders(opts) {
    var tok = (typeof opts.getAuthToken === 'function' && opts.getAuthToken()) || opts.supabaseAnon;
    return {
      'apikey': opts.supabaseAnon,
      'Authorization': 'Bearer ' + tok,
      'Content-Type': 'application/json',
      'Prefer': 'return=minimal'
    };
  }

  function _mimeType(file) {
    // Browsers sometimes return empty or wrong MIME for Office files.
    // Use file extension as authoritative source when browser type is absent.
    var t = file.type || '';
    if (t && t !== 'application/octet-stream') return t;
    var ext = (file.name || '').split('.').pop().toLowerCase();
    var map = {
      'pdf':  'application/pdf',
      'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'doc':  'application/msword',
      'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'xls':  'application/vnd.ms-excel',
      'pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      'png':  'image/png',
      'jpg':  'image/jpeg',
      'jpeg': 'image/jpeg',
      'gif':  'image/gif',
      'webp': 'image/webp',
      'txt':  'text/plain',
      'csv':  'text/csv',
    };
    return map[ext] || 'application/octet-stream';
  }

  function _uploadBytes(opts, path, file) {
    var url = opts.supabaseUrl + '/storage/v1/object/' + opts.storageBucket + '/' + path;
    return fetch(url, {
      method: 'POST',
      headers: Object.assign({}, _storageHeaders(opts), {
        'Content-Type': _mimeType(file),
        'x-upsert': 'true'
      }),
      body: file
    });
  }

  // Shrink a large photo before upload (iPhone shots are several MB each).
  // "Balanced": downscale to a 2048px long edge and re-encode JPEG ~80% — a
  // ~4MB photo becomes ~300-500KB, still sharp on screen and in PDFs, and the
  // thumbnail film strip loads far faster. Images ONLY; PDFs/docs pass through
  // untouched. Resolves to { blob, name, type } when it helped, or null to
  // upload the original (not an image, already small, animated GIF/SVG, or the
  // browser can't decode it — e.g. HEIC on desktop Chrome, which keeps the
  // original; iOS Safari decodes HEIC to the canvas and converts it to JPEG).
  function _compressImage(file) {
    return new Promise(function(resolve){
      try {
        if (!file) return resolve(null);
        var name = file.name || 'photo';
        var type = (file.type || '').toLowerCase();
        var isImg = type.indexOf('image/') === 0 ||
          /\.(jpe?g|png|webp|heic|heif|bmp)$/i.test(name);
        // Leave vectors and animated GIFs alone (re-encoding would wreck them),
        // and skip tiny images that won't benefit.
        if (!isImg) return resolve(null);
        if (/svg/i.test(type) || /\.svg$/i.test(name)) return resolve(null);
        if (/gif/i.test(type) || /\.gif$/i.test(name)) return resolve(null);
        if (file.size && file.size < 300 * 1024) return resolve(null);
        if (typeof document === 'undefined' || !document.createElement) return resolve(null);
        var MAX = 2048, Q = 0.8;
        var url = URL.createObjectURL(file);
        var img = new Image();
        var done = false;
        var finish = function(val){ if (done) return; done = true; try { URL.revokeObjectURL(url); } catch(_e){} resolve(val); };
        img.onload = function(){
          try {
            var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
            if (!w || !h) return finish(null);
            var scale = Math.min(1, MAX / Math.max(w, h));
            var tw = Math.max(1, Math.round(w * scale)), th = Math.max(1, Math.round(h * scale));
            var canvas = document.createElement('canvas');
            canvas.width = tw; canvas.height = th;
            var ctx = canvas.getContext('2d');
            if (!ctx) return finish(null);
            // Flatten any transparency onto white — JPEG has no alpha channel.
            ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, tw, th);
            ctx.drawImage(img, 0, 0, tw, th);
            canvas.toBlob(function(blob){
              // Keep the compressed copy only when it actually saved space.
              if (!blob || (file.size && blob.size >= file.size)) return finish(null);
              var base = name.replace(/\.[^.]+$/, '') || 'photo';
              finish({ blob: blob, name: base + '.jpg', type: 'image/jpeg' });
            }, 'image/jpeg', Q);
          } catch (_e) { finish(null); }
        };
        img.onerror = function(){ finish(null); };
        img.src = url;
      } catch (_e) { resolve(null); }
    });
  }

  function _signUrl(opts, path) {
    var url = opts.supabaseUrl + '/storage/v1/object/sign/' + opts.storageBucket + '/' + path;
    return fetch(url, {
      method: 'POST',
      headers: Object.assign({}, _storageHeaders(opts), { 'Content-Type':'application/json' }),
      // 24h, not 1h: staff open a document then come back to the tab / refresh
      // it later, and a 1h token had expired by then ("InvalidJWT: exp claim
      // timestamp check failed"). A full work day covers a normal session.
      body: JSON.stringify({ expiresIn: 86400 })
    }).then(function(r){ return r.ok ? r.json() : null; })
      .then(function(d){
        if (!d || !d.signedURL && !d.signedUrl) return null;
        var rel = d.signedURL || d.signedUrl;
        // Supabase returns a relative path; prepend storage host
        return opts.supabaseUrl + '/storage/v1' + rel;
      });
  }

  function _deleteObject(opts, path) {
    var url = opts.supabaseUrl + '/storage/v1/object/' + opts.storageBucket + '/' + path;
    return fetch(url, { method:'DELETE', headers: _storageHeaders(opts) });
  }

  function _saveMeta(opts, path, name, size, type, category) {
    var url = opts.supabaseUrl + '/rest/v1/' + opts.auditTable;
    var actor = (typeof opts.getActor === 'function' && opts.getActor()) || 'staff';
    // Column name is `detail` (singular) in both housing_audit_log and
    // finance_audit_log. Type differs: housing is text, finance is jsonb.
    // opts.detailAsJson:true sends the object directly (jsonb-friendly);
    // default stringifies (text-friendly). See PLAN.md schema notes.
    var detailPayload = { path:path, name:name, size:size, type:type, category:category||'other',
                          actor_name: (window.HOUSING_SESSION && window.HOUSING_SESSION.name) || '' };
    return fetch(url, {
      method: 'POST',
      headers: _restHeaders(opts),
      body: JSON.stringify({
        entity_type: opts.entityType,
        entity_id:   String(opts.entityId),
        action:      'file_uploaded',
        detail:      opts.detailAsJson ? detailPayload : JSON.stringify(detailPayload),
        actor:       actor,
        created_at:  new Date().toISOString()
      })
    });
  }

  // Moving a file between libraries is a metadata-only operation: the storage
  // object never moves (listing is by entity, not path; signed URLs are by
  // path). We write a file_uploaded row under the DESTINATION entity and a
  // file_moved marker under the SOURCE entity (which _loadMeta hides).
  function _auditFileMove(opts, dest, file) {
    var url = opts.supabaseUrl + '/rest/v1/' + opts.auditTable;
    var actor = (typeof opts.getActor === 'function' && opts.getActor()) || 'staff';
    var actorName = (window.HOUSING_SESSION && window.HOUSING_SESSION.name) || '';
    var now = new Date().toISOString();
    var destDetail = { path:file.path, name:file.name, size:file.size, type:file.type,
                       category: dest.defaultCategory || 'other', actor_name: actorName };
    var srcDetail  = { path:file.path, name:file.name, to: (dest.label || ''), actor_name: actorName };
    // 1) show it in the destination library
    return fetch(url, {
      method: 'POST', headers: _restHeaders(opts),
      body: JSON.stringify({
        entity_type: dest.entityType, entity_id: String(dest.entityId),
        action: 'file_uploaded',
        detail: opts.detailAsJson ? destDetail : JSON.stringify(destDetail),
        actor: actor, created_at: now
      })
    }).then(function(r1){
      if (r1 && !r1.ok) return r1.text().then(function(b){ throw new Error('dest '+r1.status+': '+b); });
      // 2) hide it from the source library (written a tick later so it is the
      //    newest event for this path under the source entity)
      return fetch(url, {
        method: 'POST', headers: _restHeaders(opts),
        body: JSON.stringify({
          entity_type: opts.entityType, entity_id: String(opts.entityId),
          action: 'file_moved',
          detail: opts.detailAsJson ? srcDetail : JSON.stringify(srcDetail),
          actor: actor, created_at: new Date(Date.now() + 1).toISOString()
        })
      }).then(function(r2){
        if (r2 && !r2.ok) return r2.text().then(function(b){ throw new Error('src '+r2.status+': '+b); });
      });
    });
  }

  function _loadMeta(opts) {
    // We list by entity + action=file_uploaded AND exclude any rows that
    // have been marked 'file_deleted' for the same path. A small query
    // gets us both in one round-trip.
    // Column is `detail` (singular). housing_audit_log stores it as text
    // (stringified JSON); finance_audit_log stores it as jsonb (object).
    // _parseDetail handles both cases tolerantly.
    var base = opts.supabaseUrl + '/rest/v1/' + opts.auditTable +
      '?entity_type=eq.' + encodeURIComponent(opts.entityType) +
      '&entity_id=eq.' + encodeURIComponent(String(opts.entityId)) +
      '&action=in.(file_uploaded,file_deleted,file_undeleted,file_purged,file_category_changed,file_archived,file_restored,file_moved)' +
      '&order=created_at.desc&limit=500';
    var tok = (typeof opts.getAuthToken === 'function' && opts.getAuthToken()) || opts.supabaseAnon;
    return fetch(base, {
      headers: { 'apikey': opts.supabaseAnon, 'Authorization': 'Bearer ' + tok, 'Accept':'application/json' }
    }).then(function(r){ return r.ok ? r.json() : []; })
      .then(function(rows){
        if (!Array.isArray(rows)) return [];
        var purgedPaths = {};       // path → true (permanently deleted; never shown)
        var deletedState = {};      // path → true/false (latest delete/undelete wins → Recycle bin)
        var categoryOverrides = {}; // path → latest category
        var archivedState = {};     // path → true/false (latest archive/restore wins)
        var movedState = {};        // path → true if newest upload/move event is a move (file lives in another library now)
        // Rows are ordered desc — first occurrence of each action per path wins.
        var seenCatPath = {};
        var seenArchPath = {};
        var seenDelPath = {};
        var seenMovePath = {};
        rows.forEach(function(r){
          // "Moved out" vs "(re)uploaded here" is latest-wins per path, so a file
          // moved to another library and later moved back shows up again.
          if (r.action === 'file_uploaded' || r.action === 'file_moved') {
            var dmv = _parseDetail(r.detail);
            if (dmv.path && !seenMovePath[dmv.path]) {
              seenMovePath[dmv.path] = true;
              movedState[dmv.path] = (r.action === 'file_moved');
            }
          }
          if (r.action === 'file_purged') {
            var dp = _parseDetail(r.detail);
            if (dp.path) purgedPaths[dp.path] = true;
          }
          if (r.action === 'file_deleted' || r.action === 'file_undeleted') {
            var dd = _parseDetail(r.detail);
            if (dd.path && !seenDelPath[dd.path]) {
              seenDelPath[dd.path] = true;
              deletedState[dd.path] = (r.action === 'file_deleted');
            }
          }
          if (r.action === 'file_category_changed') {
            var d = _parseDetail(r.detail);
            if (d.path && d.category && !seenCatPath[d.path]) {
              seenCatPath[d.path] = true;
              categoryOverrides[d.path] = d.category;
            }
          }
          if (r.action === 'file_archived' || r.action === 'file_restored') {
            var da = _parseDetail(r.detail);
            if (da.path && !seenArchPath[da.path]) {
              seenArchPath[da.path] = true;
              archivedState[da.path] = (r.action === 'file_archived');
            }
          }
        });
        var files = [];
        var seenPath = {};
        rows.forEach(function(r){
          if (r.action !== 'file_uploaded') return;
          var d = _parseDetail(r.detail);
          // Purged files are gone for good (bytes removed + record closed); never
          // list them. Soft-deleted files are KEPT (flagged) so they can show in
          // the Recycle bin and be restored. Moved-away files are hidden here
          // (they now live under another library's entity).
          if (!d.path || purgedPaths[d.path] || movedState[d.path]) return;
          if (seenPath[d.path]) return;
          seenPath[d.path] = true;
          files.push({
            path: d.path,
            name: d.name || d.path.split('/').pop(),
            size: d.size || 0,
            type: d.type || '',
            category: categoryOverrides[d.path] || d.category || 'other',
            archived: !!archivedState[d.path],
            deleted: !!deletedState[d.path],
            addedAt: (r.created_at || '').slice(0,10),
            addedBy: r.actor || ''
          });
        });
        return files;
      });
  }

  // Tolerant: handles text columns (stringified JSON) and jsonb columns
  // (already-parsed objects). Returns {} on anything unparseable.
  function _parseDetail(v) {
    if (v == null) return {};
    if (typeof v === 'object') return v;
    if (typeof v === 'string') {
      try { return JSON.parse(v); } catch(e) { return {}; }
    }
    return {};
  }

  function _markDeleted(opts, path, name) {
    var url = opts.supabaseUrl + '/rest/v1/' + opts.auditTable;
    var actor = (typeof opts.getActor === 'function' && opts.getActor()) || 'staff';
    var detailPayload = { path:path, name:name };
    return fetch(url, {
      method:'POST',
      headers: _restHeaders(opts),
      body: JSON.stringify({
        entity_type: opts.entityType,
        entity_id:   String(opts.entityId),
        action:      'file_deleted',
        detail:      opts.detailAsJson ? detailPayload : JSON.stringify(detailPayload),
        actor:       actor,
        created_at:  new Date().toISOString()
      })
    });
  }

  // Soft-archive / restore a file — writes an append-only audit row. The object
  // is NEVER removed from storage; it is only hidden from the normal list and
  // recoverable via restore. Opt-in per DocLibrary via opts.canArchive.
  function _markArchived(opts, path, name, archive) {
    var url = opts.supabaseUrl + '/rest/v1/' + opts.auditTable;
    var actor = (typeof opts.getActor === 'function' && opts.getActor()) || 'staff';
    var detailPayload = { path:path, name:name };
    return fetch(url, {
      method:'POST',
      headers: _restHeaders(opts),
      body: JSON.stringify({
        entity_type: opts.entityType,
        entity_id:   String(opts.entityId),
        action:      archive ? 'file_archived' : 'file_restored',
        detail:      opts.detailAsJson ? detailPayload : JSON.stringify(detailPayload),
        actor:       actor,
        created_at:  new Date().toISOString()
      })
    });
  }

  // Restore a soft-deleted file from the Recycle bin — append-only audit row.
  function _markUndeleted(opts, path, name) {
    var url = opts.supabaseUrl + '/rest/v1/' + opts.auditTable;
    var actor = (typeof opts.getActor === 'function' && opts.getActor()) || 'staff';
    var detailPayload = { path:path, name:name };
    return fetch(url, {
      method:'POST',
      headers: _restHeaders(opts),
      body: JSON.stringify({
        entity_type: opts.entityType,
        entity_id:   String(opts.entityId),
        action:      'file_undeleted',
        detail:      opts.detailAsJson ? detailPayload : JSON.stringify(detailPayload),
        actor:       actor,
        created_at:  new Date().toISOString()
      })
    });
  }

  // Permanently remove a soft-deleted file: delete the storage object AND close
  // the record with a file_purged row so it never returns to the Recycle bin.
  function _purgeFile(opts, path, name) {
    var url = opts.supabaseUrl + '/rest/v1/' + opts.auditTable;
    var actor = (typeof opts.getActor === 'function' && opts.getActor()) || 'staff';
    var detailPayload = { path:path, name:name };
    return _deleteObject(opts, path).then(function(){
      return fetch(url, {
        method:'POST',
        headers: _restHeaders(opts),
        body: JSON.stringify({
          entity_type: opts.entityType,
          entity_id:   String(opts.entityId),
          action:      'file_purged',
          detail:      opts.detailAsJson ? detailPayload : JSON.stringify(detailPayload),
          actor:       actor,
          created_at:  new Date().toISOString()
        })
      });
    });
  }

  function _updateCategory(opts, path, name, newCategory) {
    var url = opts.supabaseUrl + '/rest/v1/' + opts.auditTable;
    var actor = (typeof opts.getActor === 'function' && opts.getActor()) || 'staff';
    var detailPayload = { path:path, name:name, category:newCategory };
    return fetch(url, {
      method:'POST',
      headers: _restHeaders(opts),
      body: JSON.stringify({
        entity_type: opts.entityType,
        entity_id:   String(opts.entityId),
        action:      'file_category_changed',
        detail:      opts.detailAsJson ? detailPayload : JSON.stringify(detailPayload),
        actor:       actor,
        created_at:  new Date().toISOString()
      })
    });
  }

  // ── Factory ──────────────────────────────────────────────────────────
  function create(mountEl, opts) {
    opts = opts || {};
    // Required opts
    ['entityType','entityId','pathPrefix','supabaseUrl','supabaseAnon','storageBucket']
      .forEach(function(k){ if (!opts[k]) throw new Error('DocLibrary: opts.'+k+' required'); });
    // Defaults
    opts.categories = opts.categories && opts.categories.length ? opts.categories : [
      { key:'other', label:'Other', icon:'\uD83D\uDCCE' }
    ];
    opts.auditTable = opts.auditTable || 'housing_audit_log';
    opts.maxSizeMB  = opts.maxSizeMB || 25;

    var state = {
      files: [],
      loading: true,
      filter: 'all',      // category key or 'all'
      uploadCategory: opts.categories[0].key,
      uploading: false,
      error: null,
      showArchived: false, // when opts.canArchive: toggles the archived-files view
      showDeleted: false   // toggles the Recycle bin (soft-deleted files) view
    };

    // Build DOM once
    var root = document.createElement('div');
    root.className = 'std-table-card doclib';
    mountEl.appendChild(root);

    function render() {
      // Soft-deleted files live in the Recycle bin; archived files in the archived
      // view (only when canArchive). The normal list hides both.
      var deletedFiles  = state.files.filter(function(f){ return f.deleted; });
      var activeFiles   = state.files.filter(function(f){ return !f.archived && !f.deleted; });
      var archivedFiles = state.files.filter(function(f){ return f.archived && !f.deleted; });
      var inDeleted  = !!(state.showDeleted && !opts.readOnly);
      var inArchived = !inDeleted && !!(opts.canArchive && state.showArchived);
      var viewFiles  = inDeleted ? deletedFiles : (inArchived ? archivedFiles : activeFiles);

      // Settings > Approval Authority gate: who may DELETE / ARCHIVE / purge a
      // file. Uploading, viewing and RESTORING stay available to any non-readOnly
      // viewer; only the destructive actions are gated. Fail-open where the auth
      // layer isn't loaded (e.g. a public portal page) or the role is unknown, so
      // document management never breaks on a page without the staff auth layer.
      var canDeleteDocs = (function(){
        try {
          if (typeof APPROVAL_AUTHORITY === 'undefined' || !APPROVAL_AUTHORITY.can) return true;
          var role = (typeof window !== 'undefined' && window.currentRole) || '';
          if (!role) return true;
          return APPROVAL_AUTHORITY.can('deleteDocuments', role);
        } catch(e){ return true; }
      })();

      // Destinations for the per-row "Move" action (other libraries on the same
      // record). Supplied by the host via opts.moveTargets(); empty/absent for
      // the many single-library callers, which then show no Move control.
      var moveDests = [];
      try { if (typeof opts.moveTargets === 'function') moveDests = opts.moveTargets() || []; } catch(_e){ moveDests = []; }
      var canMove = !opts.readOnly && moveDests.length > 0;

      var hasFiles = viewFiles.length > 0;
      var filtered = state.filter === 'all'
        ? viewFiles
        : viewFiles.filter(function(f){ return f.category === state.filter; });
      var totalCount = viewFiles.length;
      var shownCount = filtered.length;

      var catByKey = {};
      opts.categories.forEach(function(c){ catByKey[c.key] = c; });

      // Header (+ optional archived-view toggle when the viewer may archive)
      var archiveToggleHTML = '';
      if (opts.canArchive && !inDeleted) {
        archiveToggleHTML = inArchived
          ? '<button type="button" class="btn btn-ghost btn-sm" data-dl-arch-toggle>\u2190 Back to active</button>'
          : (archivedFiles.length
              ? '<button type="button" class="btn btn-ghost btn-sm" data-dl-arch-toggle>\uD83D\uDDC4 Archived ('+archivedFiles.length+')</button>'
              : '');
      }
      // Recycle bin toggle \u2014 soft-deleted files, restorable. Offered whenever the
      // viewer can delete (not read-only) and the bin has items, or while in it.
      var recycleToggleHTML = '';
      if (!opts.readOnly && !inArchived) {
        recycleToggleHTML = inDeleted
          ? '<button type="button" class="btn btn-ghost btn-sm" data-dl-recycle-toggle>\u2190 Back to active</button>'
          : (deletedFiles.length
              ? '<button type="button" class="btn btn-ghost btn-sm" data-dl-recycle-toggle>\uD83D\uDDD1\uFE0F Recycle bin ('+deletedFiles.length+')</button>'
              : '');
      }
      // Optional "Write Letter with AI" action (opt-in per library via
      // opts.aiLetters). Drafts a policy-grounded letter and files the PDF
      // back into THIS library. Hidden when read-only or archived.
      var aiLetterBtnHTML = (opts.aiLetters && !opts.readOnly && !inArchived && !inDeleted)
        ? '<button type="button" class="btn btn-ghost btn-sm" data-dl-ailetter><span style="color:var(--yellow);">\u2726</span> Write Letter with AI</button>'
        : '';
      var titleSuffix = inDeleted ? ' \u00B7 Recycle bin' : (inArchived ? ' \u00B7 Archived' : '');
      var headerHTML =
        '<div class="std-table-hdr">' +
          '<div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">' +
            '<h3 style="margin:0;font-size:15px;font-weight:700;">Documents' + titleSuffix + '</h3>' +
            '<span class="std-table-count">' +
              (shownCount === totalCount ? totalCount + ' total' : shownCount + ' shown \u00B7 ' + totalCount + ' total') +
            '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">' +
            aiLetterBtnHTML +
            (archiveToggleHTML || '') +
            (recycleToggleHTML || '') +
          '</div>' +
        '</div>';

      // Upload area (skipped when readOnly or viewing the archived/recycle list)
      var uploadHTML = '';
      if (!opts.readOnly && !inArchived && !inDeleted) {
        var catOptions = opts.categories.map(function(c){
          var sel = c.key === state.uploadCategory ? ' selected' : '';
          return '<option value="'+_escAttr(c.key)+'"'+sel+'>'+(c.icon?c.icon+' ':'')+_escHtml(c.label)+'</option>';
        }).join('');
        uploadHTML =
          '<div class="doclib-upload-area">' +
            '<div class="doclib-upload-drop" data-dl-drop>' +
              '<input type="file" multiple data-dl-file-input style="display:none;">' +
              '<span class="doclib-upload-icon">\uD83D\uDCC1</span>' +
              '<div class="doclib-upload-text">' +
                '<strong>Drop files here or click to upload</strong>' +
                '<span>Max ' + opts.maxSizeMB + ' MB per file</span>' +
              '</div>' +
            '</div>' +
            '<div class="doclib-upload-cat">' +
              '<label class="doclib-upload-cat-label">Category</label>' +
              '<select data-dl-cat class="std-filter-control">'+catOptions+'</select>' +
            '</div>' +
          '</div>' +
          (state.uploading ? '<div class="doclib-status doclib-status-info">Uploading\u2026</div>' : '') +
          (state.error ? '<div class="doclib-status doclib-status-error">'+_escHtml(state.error)+'</div>' : '');
      }

      // Filter chips
      var chipAll = '<button type="button" class="tic-hist-chip' +
        (state.filter==='all'?' is-active':'') + '" data-dl-chip="all">All</button>';
      var chips = opts.categories.map(function(c){
        var active = state.filter === c.key ? ' is-active' : '';
        return '<button type="button" class="tic-hist-chip'+active+'" data-dl-chip="'+_escAttr(c.key)+'">' +
          (c.icon ? c.icon + ' ' : '') + _escHtml(c.label) + '</button>';
      }).join('');
      var filterHTML =
        '<div class="doclib-filter-row">' +
          '<span class="doclib-filter-label">Category</span>' +
          '<div class="doclib-filter-chips">' + chipAll + chips + '</div>' +
        '</div>';

      // Table body
      var bodyRows;
      if (state.loading) {
        bodyRows = '<tr class="empty-row"><td colspan="5">Loading\u2026</td></tr>';
      } else if (!hasFiles) {
        bodyRows = '<tr class="empty-row"><td colspan="5">' +
          (inDeleted ? 'The recycle bin is empty.'
            : inArchived ? 'No archived documents.'
            : ('No documents yet.' + (opts.readOnly ? '' : ' Upload your first file above.'))) +
          '</td></tr>';
      } else if (!filtered.length) {
        bodyRows = '<tr class="empty-row"><td colspan="5">No documents match this filter.</td></tr>';
      } else {
        bodyRows = filtered.map(function(f){
          var cat = catByKey[f.category] || { label: f.category || 'Other', icon:'\uD83D\uDCCE' };
          var mime = (f.type || '').toLowerCase();
          var isImage = mime.indexOf('image') === 0 ||
            /\.(jpg|jpeg|png|gif|webp|heic|heif|bmp|svg)$/i.test(f.name);
          var icon = isImage
            ? '<img data-dl-thumb="'+_escAttr(f.path)+'" src="" alt="" '+
                'style="width:36px;height:36px;object-fit:cover;border-radius:4px;border:1px solid var(--border);display:none;">'
            : '<span style="font-size:16px;">'+_iconForType(f.type)+'</span>';
          var categoryCell;
          if (opts.readOnly || inArchived || inDeleted) {
            categoryCell = '<span class="std-pill std-pill-info">' + (cat.icon?cat.icon+' ':'') + _escHtml(cat.label) + '</span>';
          } else {
            var catOpts = opts.categories.map(function(c){
              return '<option value="'+_escAttr(c.key)+'"'+(c.key===f.category?' selected':'')+'>'+
                (c.icon?c.icon+' ':'')+_escHtml(c.label)+'</option>';
            }).join('');
            categoryCell = '<select class="std-filter-control doclib-cat-edit" '+
              'data-dl-cat-edit="'+_escAttr(f.path)+'" '+
              'data-dl-cat-name="'+_escAttr(f.name)+'" '+
              'style="font-size:12px;padding:3px 6px;min-width:110px;">'+catOpts+'</select>';
          }
          return '<tr>' +
            '<td style="width:44px;padding:6px 4px;">'+icon+'</td>' +
            '<td class="std-cell-primary" style="min-width:150px;max-width:320px;white-space:normal;overflow-wrap:anywhere;">' +
              '<span class="dl-file-open" data-dl-view="'+_escAttr(f.path)+'" title="Open file">' + _escHtml(f.name.replace(/^\d+_/, '')) + '</span>' +
              '<div style="font-size:11px;color:var(--muted);font-weight:normal;">' +
                _escHtml(f.addedAt||'') + (f.addedBy?' \u00B7 '+_escHtml(f.addedBy):'') + '</div>' +
            '</td>' +
            '<td>'+categoryCell+'</td>' +
            '<td class="std-cell-right std-cell-mono">'+_fmtBytes(f.size)+'</td>' +
            '<td class="std-cell-tail" style="white-space:nowrap;">' +
              (inDeleted
                ? (' <button class="btn btn-ghost btn-sm" data-dl-undel="'+_escAttr(f.path)+'" data-dl-undel-name="'+_escAttr(f.name)+'">Restore</button>' +
                   (canDeleteDocs ? ' <button class="btn btn-ghost btn-sm" style="color:var(--danger);" data-dl-purge="'+_escAttr(f.path)+'" data-dl-purge-name="'+_escAttr(f.name)+'">Delete permanently</button>' : ''))
                : inArchived
                  ? (opts.canArchive ? ' <button class="btn btn-ghost btn-sm" data-dl-restore="'+_escAttr(f.path)+'" data-dl-restore-name="'+_escAttr(f.name)+'">Restore</button>' : '')
                  : (
                      (canMove ? ' <button class="btn btn-ghost btn-sm" data-dl-move="'+_escAttr(f.path)+'">Move</button>' : '') +
                      ((opts.canArchive && canDeleteDocs) ? ' <button class="btn btn-ghost btn-sm" data-dl-arch="'+_escAttr(f.path)+'" data-dl-arch-name="'+_escAttr(f.name)+'">Archive</button>' : '') +
                      ((opts.readOnly || !canDeleteDocs) ? '' : ' <button class="btn btn-ghost btn-sm" style="color:var(--danger);" data-dl-del="'+_escAttr(f.path)+'" data-dl-del-name="'+_escAttr(f.name)+'">Delete</button>')
                    )
              ) +
            '</td>' +
          '</tr>';
        }).join('');
      }

      // Photo film strip — a horizontally scrollable row of the image files in
      // the current (filtered) view; click a frame to page through them in the
      // shared photo lightbox. Hidden unless there are at least 2 photos (a lone
      // image already shows its row thumbnail). Suppress per library with
      // opts.filmstrip === false.
      var filmStripHTML = '';
      state._filmList = null;
      if (opts.filmstrip !== false && !state.loading) {
        var imgFiles = filtered.filter(function(f){
          var m = (f.type || '').toLowerCase();
          return m.indexOf('image') === 0 || /\.(jpg|jpeg|png|gif|webp|heic|heif|bmp|svg)$/i.test(f.name);
        });
        if (imgFiles.length >= 2) {
          state._filmList = {
            paths: imgFiles.map(function(f){ return f.path; }),
            names: imgFiles.map(function(f){ return f.name.replace(/^\d+_/, ''); })
          };
          var frames = imgFiles.map(function(f, i){
            var disp = f.name.replace(/^\d+_/, '');
            return '<button type="button" class="doclib-film-frame" data-dl-strip-idx="'+i+'" title="'+_escAttr(disp)+'">' +
                '<img data-dl-thumb="'+_escAttr(f.path)+'" src="" alt="" style="display:none;">' +
                '<span class="doclib-film-name">'+_escHtml(disp)+'</span>' +
              '</button>';
          }).join('');
          // data-noswipe: the film strip is a horizontal scroller, but setting
          // only overflow-x:auto makes the browser compute overflow-y to auto
          // too, which the global swipe-between-tabs handler reads as a vertical
          // scroller and so lets a horizontal flick switch tabs instead of
          // scrolling the photos. The explicit marker opts the strip out.
          filmStripHTML =
            '<div class="doclib-film" data-noswipe>' +
              '<div class="doclib-film-label">🎞️ Photos · ' + imgFiles.length + '</div>' +
              '<div class="doclib-film-track" data-noswipe>' + frames + '</div>' +
            '</div>';
        }
      }

      var tableHTML =
        '<div class="doclib-table-wrap">' +
          '<table class="std-table doclib-table">' +
            '<thead><tr>' +
              '<th></th><th>File</th><th>Category</th>' +
              '<th class="std-cell-right">Size</th>' +
              '<th class="std-cell-tail">Actions</th>' +
            '</tr></thead>' +
            '<tbody>'+bodyRows+'</tbody>' +
          '</table>' +
        '</div>';

      root.innerHTML = headerHTML + uploadHTML + filterHTML + filmStripHTML + tableHTML;

      _wireEvents();
    }

    function _wireEvents() {
      // Chip click
      root.querySelectorAll('[data-dl-chip]').forEach(function(btn){
        btn.onclick = function(){ state.filter = btn.getAttribute('data-dl-chip'); render(); };
      });
      // Write Letter with AI — hands the entity context to the app-level letter
      // writer (ai-assistant.js) plus a saveFile() that reuses THIS library's
      // own upload path (storage + metadata + refresh), so the drafted PDF lands
      // here exactly like a manual upload.
      var aiBtn = root.querySelector('[data-dl-ailetter]');
      if (aiBtn) aiBtn.onclick = function(){
        if (typeof window.aiWriteLetter !== 'function') {
          if (typeof window.showToast === 'function') window.showToast('AI letter writer is unavailable on this page.', {type:'error'});
          return;
        }
        window.aiWriteLetter({
          entityType:    opts.entityType,
          entityId:      opts.entityId,
          recipientName: (typeof opts.aiRecipientName === 'function' ? opts.aiRecipientName() : opts.aiRecipientName) || '',
          address:       (typeof opts.aiAddress === 'function' ? opts.aiAddress() : opts.aiAddress) || '',
          saveFile: function(blob, filename, category){
            try { if (category) state.uploadCategory = category; } catch(e){}
            try {
              var file = new File([blob], filename || ('Letter-' + Date.now() + '.pdf'), { type: 'application/pdf' });
              _handleFiles([file]);
            } catch(e){
              if (typeof window.showToast === 'function') window.showToast('Could not file the letter: ' + (e && e.message ? e.message : e), {type:'error'});
            }
          }
        });
      };
      // Archived-view toggle
      var archToggle = root.querySelector('[data-dl-arch-toggle]');
      if (archToggle) archToggle.onclick = function(){ state.showArchived = !state.showArchived; state.filter = 'all'; render(); };
      // Recycle-bin toggle
      var recToggle = root.querySelector('[data-dl-recycle-toggle]');
      if (recToggle) recToggle.onclick = function(){ state.showDeleted = !state.showDeleted; state.filter = 'all'; render(); };
      // Restore a soft-deleted file from the Recycle bin
      root.querySelectorAll('[data-dl-undel]').forEach(function(btn){
        btn.onclick = function(){
          var p = btn.getAttribute('data-dl-undel');
          var n = btn.getAttribute('data-dl-undel-name');
          btn.disabled = true;
          _markUndeleted(opts, p, n).then(function(){
            var file = state.files.find(function(f){ return f.path === p; });
            if (file) file.deleted = false;
            if (typeof opts.onChange === 'function') opts.onChange('undelete', file);
            if (typeof window.showToast === 'function') window.showToast('Document restored.', {type:'info'});
            render();
          }).catch(function(){ _setError('Could not restore that document.'); btn.disabled = false; });
        };
      });
      // Permanently delete from the Recycle bin (removes the object + closes the record)
      root.querySelectorAll('[data-dl-purge]').forEach(function(btn){
        btn.onclick = function(){
          var p = btn.getAttribute('data-dl-purge');
          var n = btn.getAttribute('data-dl-purge-name');
          var disp = String(n || 'this file').replace(/^\d+_/, '');
          var ok = (typeof window.confirm === 'function') ? window.confirm('Permanently delete "' + disp + '"? This cannot be undone.') : true;
          if (!ok) return;
          btn.disabled = true;
          _purgeFile(opts, p, n).then(function(){
            state.files = state.files.filter(function(f){ return f.path !== p; });
            if (typeof opts.onChange === 'function') opts.onChange('purge', { path:p, name:n });
            if (typeof window.showToast === 'function') window.showToast('Document permanently deleted.', {type:'info'});
            render();
          }).catch(function(){ _setError('Could not permanently delete that document.'); btn.disabled = false; });
        };
      });
      // Archive a file (soft-hide, recoverable)
      root.querySelectorAll('[data-dl-arch]').forEach(function(btn){
        btn.onclick = function(){
          var p = btn.getAttribute('data-dl-arch');
          var n = btn.getAttribute('data-dl-arch-name');
          btn.disabled = true;
          _markArchived(opts, p, n, true).then(function(){
            var file = state.files.find(function(f){ return f.path === p; });
            if (file) file.archived = true;
            if (typeof opts.onChange === 'function') opts.onChange('archive', file);
            render();
          }).catch(function(){ _setError('Could not archive that file.'); btn.disabled = false; });
        };
      });
      // Restore an archived file
      root.querySelectorAll('[data-dl-restore]').forEach(function(btn){
        btn.onclick = function(){
          var p = btn.getAttribute('data-dl-restore');
          var n = btn.getAttribute('data-dl-restore-name');
          btn.disabled = true;
          _markArchived(opts, p, n, false).then(function(){
            var file = state.files.find(function(f){ return f.path === p; });
            if (file) file.archived = false;
            if (typeof opts.onChange === 'function') opts.onChange('restore', file);
            render();
          }).catch(function(){ _setError('Could not restore that file.'); btn.disabled = false; });
        };
      });
      // Category dropdown (upload)
      var cat = root.querySelector('[data-dl-cat]');
      if (cat) cat.onchange = function(){ state.uploadCategory = cat.value; };
      // Drop zone click opens file picker
      var drop = root.querySelector('[data-dl-drop]');
      var fi   = root.querySelector('[data-dl-file-input]');
      if (drop && fi) {
        drop.onclick = function(){ fi.click(); };
        drop.ondragover = function(e){ e.preventDefault(); drop.classList.add('is-drag'); };
        drop.ondragleave = function(){ drop.classList.remove('is-drag'); };
        drop.ondrop = function(e){
          e.preventDefault(); drop.classList.remove('is-drag');
          if (e.dataTransfer && e.dataTransfer.files) _handleFiles(e.dataTransfer.files);
        };
        fi.onchange = function(){ _handleFiles(fi.files); fi.value = ''; };
      }
      // Film-strip frame → open the shared photo lightbox at that image. Where
      // the lightbox isn't loaded (e.g. a public portal page that has no
      // shared-data.js), fall back to opening the signed URL in a new tab.
      root.querySelectorAll('[data-dl-strip-idx]').forEach(function(btn){
        btn.onclick = function(){
          var idx  = parseInt(btn.getAttribute('data-dl-strip-idx'), 10) || 0;
          var list = state._filmList;
          if (!list || !list.paths.length) return;
          if (typeof window.openPhotoLightbox === 'function') {
            window.openPhotoLightbox(list.paths, list.names, idx);
          } else {
            var tab = window.openPendingTab();   // inside the tap, before the fetch (iPad pop-up blocker)
            _signUrl(opts, list.paths[idx]).then(function(u){ if (u) tab.go(u); else tab.fail(); }, function(){ tab.fail(); });
          }
        };
      });
      // Image thumbnails — lazy-load signed URLs ONLY when a thumbnail scrolls
      // into view. Loading all of them up front fired one sign request + one
      // image fetch PER photo at once; a unit with 50+ contractor photos meant
      // 100+ simultaneous requests to Storage, which on a cell connection timed
      // out and left the film strip / row thumbnails blank. An Intersection
      // Observer keeps it to the handful actually on screen (the horizontal film
      // strip only shows ~4 at a time), and an onerror swaps in a placeholder so
      // an undecodable image (e.g. a leftover HEIC) is never an empty box.
      state._thumbUrlCache = state._thumbUrlCache || {};
      function _thumbPlaceholder(img){
        try {
          img.style.display = 'none';
          var p = img.parentNode;
          if (p && !p.querySelector('.dl-thumb-ph')) {
            var s = document.createElement('span');
            s.className = 'dl-thumb-ph';
            s.textContent = '🖼️';
            s.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;width:100%;height:100%;min-width:36px;min-height:36px;font-size:16px;opacity:.45;';
            p.insertBefore(s, img);
          }
        } catch (_e) {}
      }
      function _loadThumb(img){
        if (!img || img.getAttribute('data-dl-thumb-done')) return;
        img.setAttribute('data-dl-thumb-done', '1');
        var path = img.getAttribute('data-dl-thumb');
        if (!path) return;
        var apply = function(u){
          if (!u) { _thumbPlaceholder(img); return; }
          img.onerror = function(){ _thumbPlaceholder(img); };
          img.onload  = function(){ img.style.display = 'block'; };
          img.src = u;
        };
        var hit = state._thumbUrlCache[path];
        if (hit && hit.exp > Date.now()) { apply(hit.url); return; }
        _signUrl(opts, path).then(function(u){
          if (u) { state._thumbUrlCache[path] = { url: u, exp: Date.now() + 45*60*1000 }; apply(u); }
          else _thumbPlaceholder(img);
        }).catch(function(){ _thumbPlaceholder(img); });
      }
      var _thumbEls = Array.prototype.slice.call(root.querySelectorAll('[data-dl-thumb]'));
      if (_thumbEls.length) {
        if (typeof IntersectionObserver === 'function') {
          // Observe a VISIBLE host, not the <img> itself: the thumbnails start
          // display:none (so a not-yet-loaded image isn't a broken box), and an
          // IntersectionObserver never fires for a display:none element — so
          // observing the img directly meant nothing ever loaded. Watch its
          // parent (the film frame / table cell, always laid out) and resolve
          // the img from it when it scrolls into view.
          var _thumbIO = new IntersectionObserver(function(entries){
            entries.forEach(function(en){
              if (!en.isIntersecting) return;
              var img = en.target.querySelector('[data-dl-thumb]');
              if (img) _loadThumb(img);
              _thumbIO.unobserve(en.target);
            });
          }, { rootMargin: '250px' });
          _thumbEls.forEach(function(img){ _thumbIO.observe(img.parentNode || img); });
        } else {
          // No IO (very old browser): fall back to loading them all.
          _thumbEls.forEach(_loadThumb);
        }
      }
      // Inline category edit
      root.querySelectorAll('[data-dl-cat-edit]').forEach(function(sel){
        sel.onchange = function(){
          var path    = sel.getAttribute('data-dl-cat-edit');
          var name    = sel.getAttribute('data-dl-cat-name');
          var newCat  = sel.value;
          var file    = state.files.find(function(f){ return f.path === path; });
          var _prevCat = file ? file.category : null;
          if (file) file.category = newCat;
          _updateCategory(opts, path, name, newCat).catch(function(e){
            console.warn('[doclib] category update failed:', e);
            _setError('Could not save category change.');
            // Revert the optimistic change so the UI doesn't show a category that
            // was never written (it would otherwise snap back only on next refresh).
            if (file) file.category = _prevCat;
            try { sel.value = _prevCat; } catch(_e){}
          });
          if (typeof opts.onChange === 'function') opts.onChange('category', file);
        };
      });
      // View (filename) — open the file
      root.querySelectorAll('[data-dl-view]').forEach(function(btn){
        btn.onclick = function(){
          var p = btn.getAttribute('data-dl-view');
          var tab = window.openPendingTab();   // inside the tap, before the fetch (iPad pop-up blocker)
          _signUrl(opts, p).then(function(u){
            if (u) tab.go(u);
            else { tab.fail(); _setError('Could not generate link for that file.'); }
          }).catch(function(){ tab.fail(); _setError('Could not generate link for that file.'); });
        };
      });
      // Move — pick a destination library and re-home the file (metadata only)
      root.querySelectorAll('[data-dl-move]').forEach(function(btn){
        btn.onclick = function(){
          var p = btn.getAttribute('data-dl-move');
          var file = state.files.find(function(f){ return f.path === p; });
          if (!file) return;
          var dests = [];
          try { if (typeof opts.moveTargets === 'function') dests = opts.moveTargets() || []; } catch(_e){ dests = []; }
          if (!dests.length) return;
          var dispName = (file.name || '').replace(/^\d+_/, '');
          var ov = document.createElement('div');
          ov.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:20px;';
          var destBtns = dests.map(function(d, i){
            return '<button type="button" class="btn btn-ghost" data-mv-idx="'+i+'" style="width:100%;justify-content:flex-start;margin-bottom:8px;">📁 '+_escHtml(d.label||('Library '+(i+1)))+'</button>';
          }).join('');
          ov.innerHTML =
            '<div style="background:var(--surface);border-radius:14px;max-width:420px;width:100%;box-shadow:var(--shadow);overflow:hidden;">' +
              '<div class="modal-hdr compact"><div>' +
                '<div class="modal-hdr-title">Move File</div>' +
                '<div class="modal-hdr-sub">'+_escHtml(dispName)+'</div>' +
              '</div></div>' +
              '<div style="padding:16px;">' +
                '<div style="font-size:12px;color:var(--muted);margin-bottom:10px;">Choose a library to move this file into:</div>' +
                destBtns +
                '<div style="text-align:right;margin-top:6px;"><button type="button" class="btn btn-ghost btn-sm" data-mv-cancel>Cancel</button></div>' +
              '</div>' +
            '</div>';
          document.body.appendChild(ov);
          var close = function(){ try { document.body.removeChild(ov); } catch(_e){} };
          ov.addEventListener('click', function(e){ if (e.target === ov) close(); });
          ov.querySelector('[data-mv-cancel]').onclick = close;
          ov.querySelectorAll('[data-mv-idx]').forEach(function(b){
            b.onclick = function(){
              var dest = dests[parseInt(b.getAttribute('data-mv-idx'), 10)];
              if (!dest) { close(); return; }
              b.disabled = true; b.textContent = 'Moving…';
              _auditFileMove(opts, dest, file).then(function(){
                state.files = state.files.filter(function(f){ return f.path !== p; });
                if (state.pendingUploads) delete state.pendingUploads[p];
                render();
                if (typeof window.showToast === 'function') window.showToast('Moved to ' + (dest.label || 'library') + '.');
                if (typeof opts.onChange === 'function') opts.onChange('move', { path:p, to:dest });
                close();
              }).catch(function(err){
                close();
                _setError('Move failed: ' + ((err && err.message) || 'unknown error'));
                if (typeof window.showToast === 'function') window.showToast('Move failed.', { type:'error' });
              });
            };
          });
        };
      });
      root.querySelectorAll('[data-dl-del]').forEach(function(btn){
        btn.onclick = function(){
          var p = btn.getAttribute('data-dl-del');
          var n = btn.getAttribute('data-dl-del-name').replace(/^\d+_/, '');
          // Branded confirm modal — replaces browser confirm()
          var ov = document.createElement('div');
          ov.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;padding:20px;';
          ov.innerHTML =
            '<div style="background:var(--surface);border-radius:14px;max-width:420px;width:100%;box-shadow:0 24px 60px rgba(0,0,0,.35);overflow:hidden;">' +
              '<div class="modal-hdr compact">' +
                '<div>' +
                  '<div class="modal-hdr-title">Delete File?</div>' +
                  '<div class="modal-hdr-sub">This cannot be undone</div>' +
                '</div>' +
              '</div>' +
              '<div style="padding:20px;">' +
                '<p style="margin:0 0 20px;font-size:13px;color:var(--muted);line-height:1.5;">' +
                  'Are you sure you want to delete <strong style="color:var(--text);">' + _escHtml(n) + '</strong>?' +
                '</p>' +
                '<div style="display:flex;gap:10px;justify-content:flex-end;">' +
                  '<button class="btn btn-ghost" data-dl-cancel>Cancel</button>' +
                  '<button class="btn" style="background:var(--danger);color:#fff;border-color:var(--danger);" data-dl-confirm>Delete</button>' +
                '</div>' +
              '</div>' +
            '</div>';
          document.body.appendChild(ov);
          ov.querySelector('[data-dl-cancel]').onclick = function(){ document.body.removeChild(ov); };
          ov.addEventListener('click', function(e){ if (e.target === ov) document.body.removeChild(ov); });
          ov.querySelector('[data-dl-confirm]').onclick = function(){
            document.body.removeChild(ov);
            btn.disabled = true;
          var file = state.files.find(function(f){ return f.path === p; }) || { path:p, name:n };
          var deleteFlow, softDeleted = false;
          if (typeof opts.customDelete === 'function') {
            deleteFlow = Promise.resolve(opts.customDelete(file));
          } else {
            // Soft delete: KEEP the storage object, just mark it deleted so it
            // moves to the Recycle bin and can be restored. Permanent removal
            // (object + record) is a separate action inside the bin.
            softDeleted = true;
            deleteFlow = _markDeleted(opts, p, n);
          }
          deleteFlow
            .then(function(){
              if (softDeleted) {
                var ff = state.files.find(function(f){ return f.path === p; });
                if (ff) ff.deleted = true;                 // moves it to the Recycle bin
                else state.files = state.files.filter(function(f){ return f.path !== p; });
              } else {
                state.files = state.files.filter(function(f){ return f.path !== p; });
              }
              // Stop tracking it as a pending upload so refresh() won't re-add it.
              if (state.pendingUploads) delete state.pendingUploads[p];
              if (typeof opts.onChange === 'function') opts.onChange('delete', file);
              render();
            })
            .catch(function(){ _setError('Delete failed.'); btn.disabled = false; });
          };
        };
      });
    }

    function _setError(msg) {
      state.error = msg; render();
      setTimeout(function(){ state.error = null; render(); }, 4000);
    }

    function _handleFiles(fileList) {
      if (!fileList || !fileList.length) return;
      var files = Array.prototype.slice.call(fileList);

      state.uploading = true; state.error = null; render();

      // Sequential uploads \u2014 keeps order predictable + avoids rate limits
      function next(i) {
        if (i >= files.length) {
          state.uploading = false;
          return refresh();
        }
        var f = files[i];
        // Downscale/re-encode a large photo before upload. The size guard now
        // runs on the COMPRESSED result, so a 20MB iPhone photo that shrinks to
        // ~400KB uploads fine instead of being rejected up front.
        _compressImage(f).then(function(comp){
        var body   = comp ? comp.blob : f;
        var upName = comp ? comp.name : f.name;   // used for the stored path + display
        var upType = comp ? comp.type : (f.type || '');
        var upSize = comp ? comp.blob.size : f.size;
        if (upSize > opts.maxSizeMB * 1024 * 1024) {
          _setError(upName + ' exceeds the ' + opts.maxSizeMB + ' MB limit.');
          if (typeof window.showToast === 'function') window.showToast('Too large: ' + upName, { type:'error' });
          return next(i+1);
        }
        var ts = Date.now();
        var path = opts.pathPrefix.replace(/\/$/,'') + '/' + ts + '_' + _safeName(upName);
        _uploadBytes(opts, path, body).then(function(r){
          if (!r.ok) {
            return r.text().then(function(bodyTxt){
              console.error('[DocLib] Storage upload failed:', r.status, bodyTxt, 'path:', path, 'type:', upType);
              throw new Error('storage '+r.status+': ' + bodyTxt);
            });
          }
          // Storage upload succeeded — now record the metadata. If THIS step
          // fails (RLS denial on housing_audit_log), the file is in Storage but
          // invisible in the UI; the catch below surfaces that explicitly.
          return _saveMeta(opts, path, upName, upSize, upType, state.uploadCategory).then(function(metaResp){
            if (metaResp && !metaResp.ok) {
              return metaResp.text().then(function(bodyTxt){
                console.error('[DocLib] Metadata save failed:', metaResp.status, bodyTxt);
                throw new Error('metadata '+metaResp.status+': ' + bodyTxt);
              });
            }
          });
        }).then(function(){
          // Optimistic insert — show the file immediately rather than waiting for
          // the audit-log re-read, which can race the just-written file_uploaded
          // row (the "uploaded but doesn't show at first" symptom). Tracked in
          // state.pendingUploads and reconciled by refresh() once the server
          // read confirms it.
          var optimistic = {
            path:     path,
            name:     upName,
            size:     upSize,
            type:     upType || '',
            category: state.uploadCategory || 'other',
            addedAt:  new Date().toISOString().slice(0,10),
            addedBy:  (typeof opts.getActor === 'function' && opts.getActor()) || ''
          };
          state.pendingUploads = state.pendingUploads || {};
          state.pendingUploads[path] = optimistic;
          if (!state.files.some(function(x){ return x.path === path; })) {
            state.files.unshift(optimistic);
          }
          render();
          if (typeof opts.onChange === 'function') {
            opts.onChange('upload', { path:path, name:upName, category:state.uploadCategory });
          }
          next(i+1);
        }).catch(function(err){
          var msg = (err && err.message) ? err.message : 'unknown error';
          _setError('Upload failed: ' + upName + ' (' + msg + ')');
          // Also fire a toast — the in-widget banner auto-dismisses and users
          // miss it. The toast keeps the failure visible long enough to read.
          if (typeof window.showToast === 'function') {
            window.showToast('Upload failed: ' + upName, { type:'error' });
          }
          // CONTINUE with the remaining files — the old code aborted the whole
          // batch here, so dropping 5 files with a transient failure on #2
          // silently never attempted #3-#5 (and skipped the final refresh).
          next(i+1);
        });
        });
      }
      next(0);
    }

    function refresh() {
      state.loading = true; render();
      // customLoader opt overrides the default audit-log load. Expected
      // return: Promise resolving to an array of {path, name, size, type,
      // category?, addedAt?, addedBy?} objects. Any extra fields (like
      // scorecard's docId) are preserved on the file object and reach
      // customDelete if set.
      var loader = (typeof opts.customLoader === 'function')
        ? opts.customLoader()
        : _loadMeta(opts);
      return Promise.resolve(loader).then(function(files){
        var serverFiles = Array.isArray(files) ? files : [];
        // Reconcile optimistic uploads: keep any just-uploaded file the server
        // read doesn't yet reflect (read-after-write race), and stop tracking a
        // pending file once the server confirms it. Guarantees an upload never
        // flickers away between the optimistic insert and the server catching up.
        var pend = state.pendingUploads || {};
        var serverPaths = {};
        serverFiles.forEach(function(x){ if (x && x.path) serverPaths[x.path] = true; });
        Object.keys(pend).forEach(function(p){
          if (serverPaths[p]) { delete pend[p]; }      // confirmed persisted
          else { serverFiles.unshift(pend[p]); }        // not visible yet — keep showing
        });
        state.files = serverFiles;
        state.loading = false;
        render();
      }).catch(function(){
        state.loading = false;
        _setError('Could not load documents.');
      });
    }

    // Initial render + load
    render();
    refresh();

    return {
      root: root,
      refresh: refresh,
      setCategoryFilter: function(k){ state.filter = k; render(); },
      getFiles: function(){ return state.files.slice(); }
    };
  }

  return { create: create };
})();


// ═══════════════════════════════════════════════════════════════════════
// SUPABASE STORAGE HELPERS (Phase C — extracted from housing/renos)
// ───────────────────────────────────────────────────────────────────────
// These helpers were duplicated byte-for-byte across housing.html and
// renos.html. They now live here and both apps get them from shared.js.
//
// Config dependencies — these must exist as window globals BEFORE any
// helper is called. Both housing.html and renos.html already declare
// them near the top of their scripts:
//   window.SUPABASE_URL     — Supabase project URL (from NATION_CONFIG)
//   window.SUPABASE_ANON    — anon/public key (from NATION_CONFIG)
//   window.STORAGE_BUCKET   — bucket name (from NATION_CONFIG, or
//                             'housing-files' default)
//   window.HOUSING_HEADERS  — {'apikey', 'Authorization'} object used
//                             by housing_audit_log REST calls
//   window.currentRole      — optional; used as the audit 'actor'
//   window._sb              — optional; Supabase JS client for signed URLs
//
// Path conventions:
//   tenants/{unitId}/{timestamp}_{filename}
//   applications/{appId}/{timestamp}_{filename}
//   contractors/{contractorId}/{bucket}/{timestamp}_{filename}
//   units/{unitId}/photos/{timestamp}_{filename}
//   sow/{unitId}/{timestamp}_{filename}
//
// Exposes both window.SbStorage (namespaced) and the legacy top-level
// names (sbUploadFile, sbGetSignedUrl, etc.) — the latter because 15+
// existing call sites use them bare.
// ═══════════════════════════════════════════════════════════════════════
(function(){
  'use strict';

  function sbStorageHeaders() {
    var h = { 'apikey': window.SUPABASE_ANON };
    if (window.HOUSING_HEADERS && window.HOUSING_HEADERS['Authorization']) {
      h['Authorization'] = window.HOUSING_HEADERS['Authorization'];
    }
    return h;
  }

  // Return authenticated URL with properly encoded path and token
  function sbGetFileUrl(path) {
    var token = (window.HOUSING_HEADERS && window.HOUSING_HEADERS['Authorization'] || '').replace('Bearer ','');
    var encodedPath = path.split('/').map(function(seg){ return encodeURIComponent(seg); }).join('/');
    var base = window.SUPABASE_URL + '/storage/v1/object/authenticated/' + window.STORAGE_BUCKET + '/' + encodedPath;
    return token ? (base + '?token=' + encodeURIComponent(token)) : base;
  }

  // Upload a File object to Supabase Storage. Returns {path, url} or throws.
  async function sbUploadFile(path, file) {
    var url = window.SUPABASE_URL + '/storage/v1/object/' + window.STORAGE_BUCKET + '/' + path;
    var res = await fetch(url, {
      method: 'POST',
      headers: Object.assign({}, sbStorageHeaders(), { 'x-upsert': 'true' }),
      body: file
    });
    if (!res.ok) {
      var err = await res.text();
      throw new Error('Upload failed: ' + err);
    }
    return { path: path, url: sbGetFileUrl(path) };
  }

  // Get a signed URL for a file (valid 1 hour)
  async function sbGetSignedUrl(path) {
    // POST to Supabase Storage sign endpoint — returns a URL valid for 24 hours
    // that can be opened directly in a browser tab without auth headers. 24h
    // (not 1h) so a document opened during a work session doesn't 400 with
    // "InvalidJWT: exp claim timestamp check failed" when the tab is reopened
    // or refreshed later in the day.
    try {
      var signUrl = window.SUPABASE_URL + '/storage/v1/object/sign/' + window.STORAGE_BUCKET + '/' + path;
      var res = await fetch(signUrl, {
        method: 'POST',
        headers: Object.assign({}, sbStorageHeaders(), { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ expiresIn: 86400 })
      });
      if (res.ok) {
        var d = await res.json();
        var rel = d && (d.signedURL || d.signedUrl);
        if (rel) return window.SUPABASE_URL + '/storage/v1' + rel;
      }
    } catch(e) { console.warn('[sbGetSignedUrl] sign failed:', e); }
    // Last resort: authenticated URL (requires auth header — won't open in new tab)
    return sbGetFileUrl(path);
  }

  // Copy a file within the same bucket by fetching as a blob and re-uploading.
  // Supabase Storage has no native server-side copy REST endpoint.
  // Uses Authorization headers (same as sbUploadFile) rather than the token
  // query-string URL — the latter returns 400 on some paths/token lengths.
  async function sbCopyFile(sourcePath, destPath) {
    function encodePath(p) {
      return p.split('/').map(function(seg){ return encodeURIComponent(seg); }).join('/');
    }
    var downUrl = window.SUPABASE_URL + '/storage/v1/object/' + window.STORAGE_BUCKET + '/' + encodePath(sourcePath);
    var blobRes = await fetch(downUrl, { headers: sbStorageHeaders() });
    if (!blobRes.ok) throw new Error('Could not read source file: ' + sourcePath + ' (HTTP ' + blobRes.status + ')');
    var blob = await blobRes.blob();
    var upUrl = window.SUPABASE_URL + '/storage/v1/object/' + window.STORAGE_BUCKET + '/' + encodePath(destPath);
    var upRes = await fetch(upUrl, {
      method:  'POST',
      headers: Object.assign({}, sbStorageHeaders(), {
        'x-upsert':     'true',
        'Content-Type': blob.type || 'application/octet-stream'
      }),
      body: blob
    });
    if (!upRes.ok) throw new Error('Copy upload failed: ' + await upRes.text());
  }

  // Delete a file from storage
  async function sbDeleteFile(path) {
    var url = window.SUPABASE_URL + '/storage/v1/object/' + window.STORAGE_BUCKET;
    var res = await fetch(url, {
      method: 'DELETE',
      headers: Object.assign({}, sbStorageHeaders(), { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefixes: [path] })
    });
    return res.ok;
  }

  // List files under a path prefix
  async function sbListFiles(prefix) {
    var cleanPrefix = prefix.replace(/\/$/, '');
    var url = window.SUPABASE_URL + '/storage/v1/object/list/' + window.STORAGE_BUCKET;
    var res = await fetch(url, {
      method: 'POST',
      headers: Object.assign({}, sbStorageHeaders(), { 'Content-Type': 'application/json' }),
      body: JSON.stringify({ prefix: cleanPrefix, limit: 100, offset: 0, sortBy: { column: 'name', order: 'asc' } })
    });
    if (!res.ok) return [];
    var data = await res.json();
    return Array.isArray(data) ? data : [];
  }

  // Save file metadata to housing_audit_log (text detail column)
  // Returns true only when the file_uploaded audit row was actually written.
  // The DocLibrary lists files from these rows, so a swallowed failure here means
  // the object is in Storage but invisible forever. Callers that persist offline
  // (uploadFileResilient / flushOfflineFiles) check this and keep the item queued
  // for retry instead of dropping it; fire-and-forget callers can ignore it.
  async function sbSaveFileMeta(entityType, entityId, filePath, fileName, fileSize, fileType) {
    try {
      var res = await fetch(window.SUPABASE_URL + '/rest/v1/housing_audit_log', {
        method: 'POST',
        headers: Object.assign({}, window.HOUSING_HEADERS, { 'Prefer': 'return=minimal' }),
        body: JSON.stringify({
          entity_type: entityType,
          entity_id: String(entityId),
          action: 'file_uploaded',
          detail: JSON.stringify({ path: filePath, name: fileName, size: fileSize, type: fileType,
            actor_name: (window.HOUSING_SESSION && window.HOUSING_SESSION.name) || '' }),
          actor: (window.HOUSING_SESSION && window.HOUSING_SESSION.email) || window.currentRole || 'staff',
          created_at: new Date().toISOString()
        })
      });
      if (!res.ok) { console.warn('File meta save failed: HTTP ' + res.status); return false; }
      return true;
    } catch(e) { console.warn('File meta save failed:', e); return false; }
  }

  // ── Offline file queue (Phase O2) ─────────────────────────────────────────
  // sbUploadFile is a direct Storage upload that fails with no internet, so a
  // generated/signed form (PDF) can't reach the document library offline. Wrap
  // it: when offline / degraded / on failure, stash the blob + metadata in
  // IndexedDB (too big for localStorage) and flush on reconnect. The doc-library
  // "metadata" is a file_uploaded audit row written by sbSaveFileMeta.
  function _offFileDB() {
    return new Promise(function(resolve, reject){
      try {
        var rq = indexedDB.open('clfn_offline_files', 1);
        rq.onupgradeneeded = function(){ var db = rq.result; if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath:'id', autoIncrement:true }); };
        rq.onsuccess = function(){ resolve(rq.result); };
        rq.onerror   = function(){ reject(rq.error); };
      } catch(e){ reject(e); }
    });
  }
  function _offFilePut(rec) {
    return _offFileDB().then(function(db){ return new Promise(function(resolve, reject){
      var tx = db.transaction('files','readwrite');
      tx.objectStore('files').add(Object.assign({ queuedAt: Date.now() }, rec));
      tx.oncomplete = function(){ resolve(true); };
      tx.onerror    = function(){ reject(tx.error); };
    }); });
  }
  function _offFileAll() {
    return _offFileDB().then(function(db){ return new Promise(function(resolve, reject){
      var tx = db.transaction('files','readonly'); var r = tx.objectStore('files').getAll();
      r.onsuccess = function(){ resolve(r.result || []); };
      r.onerror   = function(){ reject(r.error); };
    }); });
  }
  function _offFileDel(id) {
    return _offFileDB().then(function(db){ return new Promise(function(resolve){
      var tx = db.transaction('files','readwrite'); tx.objectStore('files').delete(id);
      tx.oncomplete = function(){ resolve(true); }; tx.onerror = function(){ resolve(false); };
    }); });
  }
  function _offFileDegraded(){ return (typeof window._inDegradedMode === 'function') && window._inDegradedMode(); }

  // Upload a file + write its file_uploaded audit row; if offline / degraded /
  // it fails, queue it for later. Resolves { queued: boolean }. Drop-in for the
  // sbUploadFile + sbSaveFileMeta pair.
  async function uploadFileResilient(path, blob, meta) {
    meta = meta || {};
    // Resolve size/contentType from the blob UP FRONT so a QUEUED file carries
    // them — flushOfflineFiles reads m.size / m.contentType, which were undefined
    // before (offline-synced files showed a blank size + octet-stream type).
    if (meta.size == null && blob && blob.size != null) meta.size = blob.size;
    if (!meta.contentType && blob && blob.type) meta.contentType = blob.type;
    async function doIt(){
      await sbUploadFile(path, blob);
      var _metaOk = await sbSaveFileMeta(meta.entityType, meta.entityId, path, meta.filename,
        (meta.size != null ? meta.size : (blob && blob.size)),
        meta.contentType || (blob && blob.type) || 'application/octet-stream');
      // The storage object exists but the audit row (what the DocLibrary lists)
      // did not write — treat as a failure so the caller queues it for retry
      // instead of reporting success for a file that will never appear.
      if (!_metaOk) throw new Error('file meta write failed');
    }
    if ((typeof navigator !== 'undefined' && navigator.onLine === false) || _offFileDegraded()) {
      try { await _offFilePut({ path: path, blob: blob, meta: meta }); } catch(e){ console.warn('[offline-file] queue failed:', e); }
      return { queued: true };
    }
    try { await doIt(); return { queued: false }; }
    catch(e) {
      try { await _offFilePut({ path: path, blob: blob, meta: meta }); } catch(e2){ console.warn('[offline-file] queue failed:', e2); }
      return { queued: true };
    }
  }

  var _offFileFlushing = false;
  async function flushOfflineFiles() {
    if (_offFileFlushing) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    _offFileFlushing = true;
    var uploaded = 0;
    try {
      var items = await _offFileAll();
      for (var i = 0; i < items.length; i++) {
        var it = items[i], m = it.meta || {};
        try {
          await sbUploadFile(it.path, it.blob);
          var _metaOk = await sbSaveFileMeta(m.entityType, m.entityId, it.path, m.filename, m.size, m.contentType || 'application/octet-stream');
          if (!_metaOk) throw new Error('file meta write failed');   // keep the item queued, don't delete + count it
          await _offFileDel(it.id);
          uploaded++;
        } catch(e){ console.warn('[offline-file] flush item kept (will retry):', e); }
      }
    } catch(e){ console.warn('[offline-file] flush failed:', e); }
    _offFileFlushing = false;
    if (uploaded && typeof window.showToast === 'function') {
      window.showToast('Synced ' + uploaded + ' saved file' + (uploaded > 1 ? 's' : '') + ' to the server.', { type: 'info' });
    }
  }
  if (typeof window !== 'undefined') {
    window.uploadFileResilient = uploadFileResilient;
    window.flushOfflineFiles   = flushOfflineFiles;
    // Queue timestamps only (no blobs) -- for the stale-queue warning.
    window.offlineFilesPending = function(){
      return _offFileAll().then(function(items){
        return items.map(function(it){ return { queuedAt: it.queuedAt || null }; });
      }, function(){ return []; });
    };
    try { window.addEventListener('online', flushOfflineFiles); } catch(e){}
    try { window.addEventListener('load', function(){ setTimeout(flushOfflineFiles, 3000); }); } catch(e){}
  }

  // Load file list for an entity from audit log (filters out deleted).
  // Column is `detail` (singular, text). Uses a tolerant parser in case
  // of jsonb drift later.
  function _sbParseDetail(v) {
    if (v == null) return {};
    if (typeof v === 'object') return v;
    if (typeof v === 'string') {
      try { return JSON.parse(v); } catch(e) { return {}; }
    }
    return {};
  }
  async function sbLoadFileMeta(entityType, entityId) {
    try {
      var r = await fetch(
        window.SUPABASE_URL + '/rest/v1/housing_audit_log?entity_type=eq.'+entityType+'&entity_id=eq.'+encodeURIComponent(String(entityId))+'&action=in.(file_uploaded,file_deleted)&order=created_at.desc',
        { headers: window.HOUSING_HEADERS }
      );
      if (!r.ok) return [];
      var rows = await r.json();
      var deleted = rows.filter(function(row){ return row.action === 'file_deleted'; }).map(function(row){ return _sbParseDetail(row.detail).path; });
      return rows
        .filter(function(row){ return row.action === 'file_uploaded'; })
        .filter(function(row){ var d = _sbParseDetail(row.detail); return d.path && !deleted.includes(d.path); })
        .map(function(row){
          var d = _sbParseDetail(row.detail);
          return { path: d.path, name: d.name, size: d.size, type: d.type, category: d.category, addedAt: (row.created_at||'').slice(0,10), addedBy: row.actor, logId: row.id };
        });
    } catch(e) { return []; }
  }

  // Unified upload handler: uploads to Supabase Storage + saves metadata
  async function sbUploadAndSave(entityType, entityId, file, pathPrefix) {
    var ts = Date.now();
    var safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    var path = pathPrefix + '/' + ts + '_' + safeName;
    await sbUploadFile(path, file);
    await sbSaveFileMeta(entityType, String(entityId), path, file.name, file.size, file.type);
    return { path: path, name: file.name, size: file.size, type: file.type,
             addedAt: new Date().toISOString().slice(0,10), addedBy: window.currentRole || 'staff' };
  }

  // Expose namespaced API
  window.SbStorage = {
    storageHeaders: sbStorageHeaders,
    getFileUrl: sbGetFileUrl,
    uploadFile: sbUploadFile,
    getSignedUrl: sbGetSignedUrl,
    deleteFile: sbDeleteFile,
    listFiles: sbListFiles,
    saveFileMeta: sbSaveFileMeta,
    loadFileMeta: sbLoadFileMeta,
    uploadAndSave: sbUploadAndSave
  };
  // Expose legacy top-level aliases — 15+ call sites across housing.html
  // and renos.html use these bare names. Keep them until every caller
  // migrates to window.SbStorage.
  window.sbStorageHeaders = sbStorageHeaders;
  window.sbGetFileUrl     = sbGetFileUrl;
  window.sbUploadFile     = sbUploadFile;
  window.sbGetSignedUrl   = sbGetSignedUrl;
  window.sbCopyFile       = sbCopyFile;
  window.sbDeleteFile     = sbDeleteFile;
  window.sbListFiles      = sbListFiles;
  window.sbSaveFileMeta   = sbSaveFileMeta;
  window.sbLoadFileMeta   = sbLoadFileMeta;
  window.sbUploadAndSave  = sbUploadAndSave;
})();
