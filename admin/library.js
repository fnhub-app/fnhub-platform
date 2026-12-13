/* ============================================================================
 * library.js -- Dashboard -> System -> Document library (control plane).
 *
 * A private repository of reference documents kept for future use: audits,
 * test checklists, SOPs, guides, specifications and reports. Files go to the
 * control-plane 'nation-docs' bucket under reference/; metadata lives in
 * platform_reference_docs (schema: supabase/platform/reference_library.sql,
 * super-admin RLS). Same storage pattern as the corporate documents card in
 * reseller.js.
 *
 * Markdown / plain-text files open in an in-panel reader (rendered from the
 * file, escaped first); anything else opens in a new tab via a short-lived
 * signed URL. CSP-safe: no inline handlers, everything wired through data-act
 * and delegated change/input listeners. Uses the shared .rs-drop drop zone
 * (styles + drag-and-drop wiring come from reseller.js).
 * ========================================================================== */
(function(){
  'use strict';
  function K(){ return window._adminKit; }
  function esc(s){ return K().esc(s); }

  var LIB_CATS = [
    ['audit', 'Audit'], ['checklist', 'Test checklist'], ['sop', 'SOP / procedure'],
    ['guide', 'Guide'], ['spec', 'Specification'], ['report', 'Report'], ['other', 'Other']
  ];
  function catLabel(k){ for (var i = 0; i < LIB_CATS.length; i++){ if (LIB_CATS[i][0] === k) return LIB_CATS[i][1]; } return k || 'Other'; }
  function catOpts(sel){ return LIB_CATS.map(function(c){ return '<option value="' + c[0] + '"' + (c[0] === sel ? ' selected' : '') + '>' + esc(c[1]) + '</option>'; }).join(''); }
  function safeName(n){ return String(n || 'file').replace(/[^\w.\- ]/g, '_').slice(0, 120); }
  function isText(name){ return /\.(md|markdown|txt)$/i.test(String(name || '')); }
  function mimeFor(name){
    var e = (String(name).split('.').pop() || '').toLowerCase();
    return ({ md: 'text/markdown', markdown: 'text/markdown', txt: 'text/plain', pdf: 'application/pdf',
      png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
      csv: 'text/csv', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', zip: 'application/zip' })[e] || 'application/octet-stream';
  }
  function fmtSize(b){ b = Number(b) || 0; if (!b) return ''; if (b < 1024) return b + ' B'; if (b < 1048576) return Math.round(b / 1024) + ' KB'; return (b / 1048576).toFixed(1) + ' MB'; }

  var _docs = [];
  var _filter = { q: '', cat: '' };

  // ---- Styles (reader overlay + list) ---------------------------------------
  (function injectStyles(){
    if (document.getElementById('lib-styles')) return;
    var st = document.createElement('style'); st.id = 'lib-styles';
    st.textContent = ''
      // Drop zone + file-link look, scoped here so the library doesn't depend on
      // reseller.js having injected its (lazily added) copy of these rules.
      + '#lib-card .rs-drop{display:block;border:2px dashed var(--hair);border-radius:12px;background:var(--bg);padding:24px 18px;text-align:center;cursor:pointer;transition:border-color .15s,background .15s;box-sizing:border-box;margin-top:10px}'
      + '#lib-card .rs-drop:hover,#lib-card .rs-drop.rs-drop-over{border-color:var(--accent)}'
      + '#lib-card .rs-drop input[type=file]{display:none}'
      + '#lib-card .rs-drop .ic{font-size:24px;line-height:1;display:block;color:var(--accent)}'
      + '#lib-card .rs-drop .t{display:block;font-weight:700;font-size:14px;margin-top:7px;color:var(--ink)}'
      + '#lib-card .rs-drop .s{display:block;font-size:12px;color:var(--muted);margin-top:3px}'
      + '#lib-card .rs-filelink{background:none;border:none;padding:0;color:var(--link,#1d4ed8);font-weight:700;font-size:14px;font-family:inherit;cursor:pointer;text-align:left;word-break:break-word}'
      + '#lib-card .rs-filelink:hover{text-decoration:underline}'
      + '#lib-card .tbl-wrap{overflow-x:auto;-webkit-overflow-scrolling:touch}'
      + '#lib-card .num{text-align:right;white-space:nowrap}'
      + '#lib-card select.lib-cat-edit{min-width:140px}'
      + '#lib-card td:first-child{min-width:240px}#lib-card .rs-filelink{word-break:normal;overflow-wrap:anywhere}'
      + '#lib-card td .btns{flex-wrap:wrap;gap:6px}'
      + '.lib-tools{display:flex;gap:8px;flex-wrap:wrap;align-items:center;margin:14px 0 8px}'
      + '.lib-tools input{flex:1 1 220px;max-width:360px}.lib-tools select{max-width:220px}'
      + '.lib-desc{font-size:12px;color:var(--muted);margin-top:2px}'
      + '.lib-reader{position:fixed;inset:0;z-index:4000;background:rgba(20,24,22,.45);display:flex;align-items:stretch;justify-content:center;padding:24px}'
      + '.lib-reader-box{background:var(--surface);border-radius:14px;box-shadow:var(--shadow);width:100%;max-width:860px;display:flex;flex-direction:column;overflow:hidden}'
      + '.lib-reader-hd{display:flex;align-items:center;gap:10px;padding:14px 18px;border-bottom:1px solid var(--line)}'
      + '.lib-reader-hd h3{margin:0;flex:1;font-size:16px}'
      + '.lib-reader-hd .btn{margin-top:0}'
      + '.lib-reader-body{padding:18px 26px 28px;overflow:auto;font-size:14px;line-height:1.55;color:var(--ink)}'
      + '.lib-reader-body h1{font-size:24px;margin:4px 0 10px}.lib-reader-body h2{font-size:18px;margin:22px 0 8px;padding-bottom:4px;border-bottom:1px solid var(--line)}'
      + '.lib-reader-body h3{font-size:15px;margin:16px 0 6px}.lib-reader-body p{margin:8px 0}'
      + '.lib-reader-body ul,.lib-reader-body ol{margin:6px 0 10px;padding-left:22px}.lib-reader-body li{margin:4px 0}'
      + '.lib-reader-body ul.lib-tasks{list-style:none;padding-left:4px}.lib-reader-body ul.lib-tasks li{display:flex;gap:8px;align-items:flex-start}'
      + '.lib-reader-body ul.lib-tasks input{width:auto;margin-top:4px;flex:none}'
      + '.lib-reader-body code{background:var(--bg);border:1px solid var(--line);border-radius:4px;padding:0 4px;font-size:12.5px}'
      + '.lib-reader-body table{border-collapse:collapse;margin:10px 0}.lib-reader-body th,.lib-reader-body td{border:1px solid var(--line);padding:5px 9px;text-align:left;font-size:13px}'
      + '@media (max-width:640px){.lib-reader{padding:0}.lib-reader-box{border-radius:0}.lib-reader-body{padding:14px 16px 24px}}';
    document.head.appendChild(st);
  })();

  // ---- Card ------------------------------------------------------------------
  function cardHtml(){
    return '<div class="card" id="lib-card"><h3>Document library</h3>'
      + '<p class="sub" style="margin:0 0 4px;">Reference documents kept for future use &mdash; audits, test checklists, procedures, guides, specifications and reports. Stored privately on the control plane; super-admins only. Markdown and text files open in a reader here; other files open in a new tab.</p>'
      + '<div class="btns" style="align-items:center;flex-wrap:wrap;">'
      +   '<label for="lib-cat" style="margin:0 6px 0 0;font-size:12px;font-weight:700;">Type</label>'
      +   '<select id="lib-cat" style="max-width:220px;">' + catOpts('checklist') + '</select>'
      +   '<label for="lib-desc" style="margin:0 6px 0 14px;font-size:12px;font-weight:700;">Description</label>'
      +   '<input id="lib-desc" type="text" maxlength="240" placeholder="Optional: what it is and when to use it" style="flex:1 1 260px;max-width:420px;"/>'
      + '</div>'
      + '<label class="rs-drop"><input type="file" id="lib-file" multiple/>'
      +   '<span class="ic">↑</span><span class="t">Add documents</span>'
      +   '<span class="s">Drag &amp; drop files here, or click to choose &mdash; Markdown, text, PDF, Word, images</span></label>'
      + '<div class="msg" id="lib-msg"></div>'
      + '<div class="lib-tools">'
      +   '<input id="lib-q" type="search" placeholder="Search by name or description" value="' + esc(_filter.q) + '"/>'
      +   '<select id="lib-fcat"><option value="">All types</option>' + catOpts(_filter.cat) + '</select>'
      + '</div>'
      + '<div id="lib-list"><p class="sub">Loading&hellip;</p></div>'
      + '</div>';
  }

  window.renderLibrary = async function(){
    var mount = document.getElementById('lib-root'); if (!mount) return;
    if (!document.getElementById('lib-card')) mount.innerHTML = cardHtml();
    var host = document.getElementById('lib-list');
    try {
      var r = await K().api('GET', '/platform_reference_docs?order=uploaded_at.desc');
      if (!r.ok) throw new Error(await r.text());
      _docs = await r.json() || [];
    } catch (e){
      host.innerHTML = '<p class="note" style="color:var(--danger);">Run <code>supabase/platform/reference_library.sql</code> on the platform project, then reload.</p>';
      return;
    }
    renderList();
  };

  function renderList(){
    var host = document.getElementById('lib-list'); if (!host) return;
    var q = _filter.q.toLowerCase();
    var rows = _docs.filter(function(d){
      if (_filter.cat && d.category !== _filter.cat) return false;
      if (q && (String(d.name) + ' ' + String(d.description || '')).toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    if (!_docs.length){ host.innerHTML = '<div class="empty" style="padding:20px;text-align:center;color:var(--muted);font-size:13px;border:1px solid var(--line);border-radius:10px;">No documents yet.</div>'; return; }
    if (!rows.length){ host.innerHTML = '<div class="empty" style="padding:20px;text-align:center;color:var(--muted);font-size:13px;border:1px solid var(--line);border-radius:10px;">No documents match.</div>'; return; }
    host.innerHTML = '<div class="tbl-wrap"><table><thead><tr><th>Document</th><th>Type</th><th>Added</th><th></th></tr></thead><tbody>'
      + rows.map(function(d){
          var when = ''; try { when = new Date(d.uploaded_at).toLocaleDateString(); } catch(e){}
          var meta = [when, fmtSize(d.size_bytes), d.uploaded_by || ''].filter(Boolean).map(esc).join(' &middot; ');
          return '<tr>'
            + '<td><button class="rs-filelink" type="button" data-act="lib-open" data-id="' + esc(d.id) + '" title="Open">' + esc(d.name) + '</button>'
            +   (d.description ? '<div class="lib-desc">' + esc(d.description) + '</div>' : '') + '</td>'
            + '<td><select class="lib-cat-edit" data-id="' + esc(d.id) + '" style="font-size:12px;padding:5px 7px;max-width:180px;">' + catOpts(d.category) + '</select></td>'
            + '<td style="font-size:11px;color:var(--muted);">' + meta + '</td>'
            + '<td class="num"><div class="btns" style="justify-content:flex-end;margin:0;">'
            +   '<button class="btn sm ghost" type="button" data-act="lib-describe" data-id="' + esc(d.id) + '">Describe</button>'
            +   '<button class="btn sm ghost" type="button" data-act="lib-dl" data-id="' + esc(d.id) + '">Download</button>'
            +   '<button class="btn sm danger" type="button" data-act="lib-del" data-id="' + esc(d.id) + '">Delete</button>'
            + '</div></td></tr>';
        }).join('')
      + '</tbody></table></div>';
  }
  function byId(id){ for (var i = 0; i < _docs.length; i++){ if (_docs[i].id === id) return _docs[i]; } return null; }

  // ---- Upload ----------------------------------------------------------------
  async function upload(files){
    if (!files || !files.length) return;
    var cat = (document.getElementById('lib-cat') || {}).value || 'other';
    var desc = String((document.getElementById('lib-desc') || {}).value || '').trim();
    var done = 0, failed = [];
    for (var i = 0; i < files.length; i++){
      var file = files[i];
      K().setMsg('lib-msg', 'Uploading ' + file.name + '…', '');
      var path = 'reference/' + Date.now() + '_' + safeName(file.name);
      var mime = file.type || mimeFor(file.name);
      try {
        var up = await K().afetch(K().STORE + '/object/' + K().DOC_BUCKET + '/' + encodeURI(path), {
          method: 'POST', headers: { 'Content-Type': mime }, body: file });
        if (!up.ok){ var t = ''; try { t = await up.text(); } catch(e){} throw new Error(t.slice(0, 120)); }
        var r = await K().api('POST', '/platform_reference_docs', {
          name: file.name, category: cat, description: desc || null, path: path, mime: mime,
          size_bytes: file.size || null, uploaded_by: K().jwtEmail() }, 'return=minimal');
        if (!r.ok){ var t2 = ''; try { t2 = await r.text(); } catch(e){} throw new Error(t2.slice(0, 120) || 'metadata write failed'); }
        await K().audit('reference_doc_added', 'platform_reference_docs', file.name);
        done++;
      } catch (e){ failed.push(file.name + ' (' + String(e && e.message || e) + ')'); }
    }
    if (failed.length) K().setMsg('lib-msg', 'Added ' + done + '. Failed: ' + failed.join('; '));
    else K().setMsg('lib-msg', 'Added ' + done + ' document' + (done === 1 ? '' : 's') + '.', 'ok');
    var d = document.getElementById('lib-desc'); if (d && done) d.value = '';
    window.renderLibrary();
  }

  // ---- Open / download -------------------------------------------------------
  async function signedUrl(path){
    var r = await K().afetch(K().STORE + '/object/sign/' + K().DOC_BUCKET + '/' + encodeURI(path), {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expiresIn: 3600 }) });
    if (!r.ok) return null;
    var d = {}; try { d = await r.json(); } catch(e){}
    return (d && d.signedURL) ? (K().STORE + d.signedURL) : null;
  }
  async function openDoc(id, download){
    var d = byId(id); if (!d) return;
    if (!download && isText(d.name)) { openReader(d); return; }
    // Open the tab inside the click so a pop-up blocker doesn't stop it, then
    // point it at the signed link once that resolves.
    var w = null; try { w = window.open('', '_blank'); } catch(e){}
    var url = await signedUrl(d.path);
    if (!url){ if (w) try { w.close(); } catch(e){} K().dlgAlert('Could not open the document.'); return; }
    if (download){ url += (url.indexOf('?') >= 0 ? '&' : '?') + 'download=' + encodeURIComponent(d.name || ''); }
    if (w && !w.closed){ try { w.opener = null; w.location.href = url; return; } catch(e){} }
    window.open(url, '_blank', 'noopener');
  }

  // ---- Reader (Markdown / text) ----------------------------------------------
  function closeReader(){ var o = document.getElementById('lib-reader'); if (o) o.remove(); document.removeEventListener('keydown', escClose); }
  function escClose(e){ if (e.key === 'Escape') closeReader(); }
  async function openReader(d){
    closeReader();
    var o = document.createElement('div'); o.id = 'lib-reader'; o.className = 'lib-reader';
    o.innerHTML = '<div class="lib-reader-box" role="dialog" aria-modal="true" aria-label="' + esc(d.name) + '">'
      + '<div class="lib-reader-hd"><h3>' + esc(d.name) + '</h3>'
      +   '<button class="btn sm ghost" type="button" data-act="lib-dl" data-id="' + esc(d.id) + '">Download</button>'
      +   '<button class="btn sm" type="button" data-act="lib-reader-close">Close</button></div>'
      + '<div class="lib-reader-body" id="lib-reader-body"><p class="sub">Loading&hellip;</p></div></div>';
    document.body.appendChild(o);
    document.addEventListener('keydown', escClose);
    var body = document.getElementById('lib-reader-body');
    try {
      var url = await signedUrl(d.path); if (!url) throw new Error('no link');
      var r = await fetch(url); if (!r.ok) throw new Error('HTTP ' + r.status);
      var text = await r.text();
      body.innerHTML = /\.txt$/i.test(d.name) ? '<pre style="white-space:pre-wrap;font:inherit;margin:0;">' + esc(text) + '</pre>' : mdToHtml(text);
    } catch (e){ body.innerHTML = '<p class="note" style="color:var(--danger);">Could not load the document.</p>'; }
  }

  // Minimal Markdown -> HTML for reference docs: headings, paragraphs, bullet,
  // numbered and task lists, simple pipe tables, **bold**, *italic*, `code`,
  // [links](https://...). Every line is HTML-escaped before inline markup is
  // applied, so file content can never inject markup or script.
  function inline(s){
    s = esc(s);
    s = s.replace(/`([^`]+)`/g, '<code>$1</code>');
    s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
    s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return s;
  }
  function mdToHtml(md){
    var lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
    var out = [], para = [], list = null;
    function flushPara(){ if (para.length){ out.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; } }
    var listTag = '';
    function flushList(){ if (list){ out.push('</' + listTag + '>'); list = null; } }
    function openList(tag, cls){ var key = tag + (cls || ''); if (list !== key){ flushList(); out.push('<' + tag + (cls ? ' class="' + cls + '"' : '') + '>'); list = key; listTag = tag; } }
    for (var i = 0; i < lines.length; i++){
      var ln = lines[i], m;
      if (!ln.trim()){ flushPara(); flushList(); continue; }
      if ((m = ln.match(/^(#{1,3})\s+(.*)$/))){ flushPara(); flushList(); out.push('<h' + m[1].length + '>' + inline(m[2]) + '</h' + m[1].length + '>'); continue; }
      if (/^\s*\|.*\|\s*$/.test(ln) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])){
        flushPara(); flushList();
        var cells = function(row){ return row.trim().replace(/^\||\|$/g, '').split('|'); };
        var head = cells(ln), rows = []; i += 2;
        while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])){ rows.push(cells(lines[i])); i++; }
        i--;
        out.push('<table><thead><tr>' + head.map(function(c){ return '<th>' + inline(c.trim()) + '</th>'; }).join('') + '</tr></thead><tbody>'
          + rows.map(function(r){ return '<tr>' + r.map(function(c){ return '<td>' + inline(c.trim()) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table>');
        continue;
      }
      if ((m = ln.match(/^\s*[-*]\s+\[([ xX])\]\s+(.*)$/))){ flushPara(); openList('ul', 'lib-tasks'); out.push('<li><input type="checkbox" disabled' + (m[1] !== ' ' ? ' checked' : '') + '/><span>' + inline(m[2]) + '</span></li>'); continue; }
      if ((m = ln.match(/^\s*[-*]\s+(.*)$/))){ flushPara(); openList('ul'); out.push('<li>' + inline(m[1]) + '</li>'); continue; }
      if ((m = ln.match(/^\s*\d+[.)]\s+(.*)$/))){ flushPara(); openList('ol'); out.push('<li>' + inline(m[1]) + '</li>'); continue; }
      flushList(); para.push(ln.trim());
    }
    flushPara(); flushList();
    return out.join('\n');
  }
  window._libMdToHtml = mdToHtml;   // exposed for testing

  // ---- Edit / delete ---------------------------------------------------------
  async function setCategory(id, cat){
    var r = await K().api('PATCH', '/platform_reference_docs?id=eq.' + encodeURIComponent(id), { category: cat }, 'return=minimal');
    if (r.ok){ var d = byId(id); if (d) d.category = cat; try { await K().audit('reference_doc_category_changed', 'platform_reference_docs', id + ' -> ' + cat); } catch(e){} K().setMsg('lib-msg', 'Type updated.', 'ok'); }
    else K().setMsg('lib-msg', 'Could not update the type.');
  }
  async function describe(id){
    var d = byId(id); if (!d) return;
    var val = await K().dlgPrompt('Description for ' + d.name, d.description || '', { title: 'Describe document', okText: 'Save' });
    if (val === null || val === undefined) return;
    val = String(val).trim().slice(0, 240);
    var r = await K().api('PATCH', '/platform_reference_docs?id=eq.' + encodeURIComponent(id), { description: val || null }, 'return=minimal');
    if (r.ok){ d.description = val || null; renderList(); K().setMsg('lib-msg', 'Description saved.', 'ok'); }
    else K().setMsg('lib-msg', 'Could not save the description.');
  }
  async function remove(id){
    var d = byId(id); if (!d) return;
    if (!(await K().dlgConfirm('Delete ' + d.name + '? This cannot be undone.', { title: 'Delete document', okText: 'Delete' }))) return;
    try { await K().afetch(K().STORE + '/object/' + K().DOC_BUCKET + '/' + encodeURI(d.path), { method: 'DELETE' }); } catch(e){}
    var r = await K().api('DELETE', '/platform_reference_docs?id=eq.' + encodeURIComponent(id), null, 'return=minimal');
    if (r.ok){ await K().audit('reference_doc_deleted', 'platform_reference_docs', d.name); window.renderLibrary(); }
    else K().dlgAlert('Could not delete the document.');
  }

  // ---- Wiring (delegated; CSP-safe) ------------------------------------------
  document.addEventListener('click', function(e){
    var el = e.target && e.target.closest ? e.target.closest('[data-act]') : null; if (!el) return;
    var act = el.getAttribute('data-act'); if (act.indexOf('lib-') !== 0) return;
    var id = el.getAttribute('data-id') || '';
    switch (act){
      case 'lib-open':         openDoc(id, false); break;
      case 'lib-dl':           openDoc(id, true); break;
      case 'lib-describe':     describe(id); break;
      case 'lib-del':          remove(id); break;
      case 'lib-reader-close': closeReader(); break;
    }
  });
  document.addEventListener('click', function(e){ if (e.target && e.target.id === 'lib-reader') closeReader(); });
  document.addEventListener('change', function(e){
    var t = e.target; if (!t) return;
    if (t.id === 'lib-file'){ upload(Array.prototype.slice.call(t.files || [])); t.value = ''; }
    if (t.id === 'lib-fcat'){ _filter.cat = t.value; renderList(); }
    if (t.classList && t.classList.contains('lib-cat-edit')) setCategory(t.getAttribute('data-id'), t.value);
  });
  document.addEventListener('input', function(e){
    var t = e.target; if (t && t.id === 'lib-q'){ _filter.q = t.value; renderList(); }
  });
})();
