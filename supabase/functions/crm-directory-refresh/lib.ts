// Pure helpers for crm-directory-refresh: page parsing, matching and URL safety.
// No network, no secrets, so they can be tested on their own. ASCII-only.

// deno-lint-ignore-file no-explicit-any
export type Person = { name: string | null; title: string | null; role: string; email: string | null; phone: string | null }

export const ROLES = ['housing_director', 'housing_manager', 'housing_staff', 'public_works', 'administration']

const ENT: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'" }
export function decode(s: string): string {
  return String(s || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    if (e[0] === '#') {
      const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m
    }
    return ENT[e.toLowerCase()] ?? m
  })
}
// Lower-case, no accents, punctuation collapsed: how names are compared.
export function norm(s: unknown): string {
  return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[\u2018\u2019\u02bc'`]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()
}
export function digits(s: unknown): string { return String(s || '').replace(/\D/g, '') }
function tight(s: unknown): string { return norm(s).replace(/ /g, '') }
export function phoneCore(s: unknown): string {
  const main = String(s || '').split(/ext|poste|local|x\.?\s*\d|#/i)[0]
  return digits(main).replace(/^1(?=\d{10}$)/, '')
}

// ---- Indigenous Services Canada pages ---------------------------------------
export function field(html: string, id: string): string {
  const m = html.match(new RegExp('id="plcMain_' + id + '"[^>]*>([\\s\\S]*?)</(?:span|a)>'))
  return m ? decode(m[1].replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim() : ''
}
function title(s: string): string {
  return s.toLowerCase().replace(/(^|[^a-z0-9'\u2019\u00e0-\u024f])([a-z\u00e0-\u024f])/g, (_m, a, b) => a + b.toUpperCase())
    .replace(/\bMc([a-z])/g, (_m, b) => 'Mc' + b.toUpperCase())
}
export function address(raw: string): string {
  return raw.split(',').map((p) => p.trim()).filter(Boolean)
    .map((p) => p.length === 2 ? p : title(p).replace(/\b(Po|Rr|Nw|Ne|Sw|Se)\b/g, (x) => x.toUpperCase())).join(', ')
}
export function isoDate(us: string): string | null {
  const m = us.match(/^(\d\d)\/(\d\d)\/(\d{4})$/)
  return m && m[3] !== '9999' && m[3] !== '2999' ? m[3] + '-' + m[1] + '-' + m[2] : null
}
export function chiefOf(html: string): { name: string; term: string | null } | null {
  const at = html.lastIndexOf('dgOfficialsList')
  if (at < 0) return null
  for (const r of html.slice(at).match(/<tr[^>]*>[\s\S]*?<\/tr>/g) || []) {
    const c = (r.match(/<td[^>]*>[\s\S]*?<\/td>/g) || []).map((x) => decode(x.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim())
    if (c.length >= 3 && c[0].toLowerCase() === 'chief' && c[1]) return { name: title((c[2] + ' ' + c[1]).trim()), term: isoDate(c[4] || '') }
  }
  return null
}
export function population(html: string): { total: number; on: number } | null {
  const n = (id: string) => { const v = field(html, id).replace(/[^\d]/g, ''); return v ? Number(v) : NaN }
  const total = n('txtTotalPopulation'), off = n('txtMalesOffReserve') + n('txtFemalesOffReserve')
  return total > 0 && off >= 0 && off <= total ? { total, on: total - off } : null
}
function site(u: unknown): string { return String(u || '').toLowerCase().replace(/^https?:\/\/(www\.)?/, '').replace(/\/+$/, '') }

// Official values that really changed. Formatting differences are ignored, and a
// blank on the official page never erases a value we hold.
export function officialChanges(acc: any, next: Record<string, string | null>): Record<string, { from: any; to: any }> {
  const out: Record<string, { from: any; to: any }> = {}
  for (const k of Object.keys(next)) {
    const to = next[k]
    if (!to) continue
    const same = k === 'phone' ? digits(acc[k]) === digits(to) : k === 'website' ? site(acc[k]) === site(to) : k === 'chief_term_end' ? acc[k] === to : tight(acc[k]) === tight(to)
    if (!same) out[k] = { from: acc[k] ?? null, to }
  }
  return out
}

// ---- Nation websites ---------------------------------------------------------
// Public web addresses only: never an IP, a port, or an internal name.
export function safeUrl(u: string, base?: string): URL | null {
  try {
    const x = new URL(u, base)
    if (x.protocol !== 'http:' && x.protocol !== 'https:') return null
    if (x.port || x.username || x.password) return null
    const h = x.hostname.toLowerCase()
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(h) || !/\.(?=[a-z0-9-]*[a-z])[a-z0-9-]{2,}$/.test(h)) return null
    if (/\.(local|internal|localhost|lan|home|corp|arpa|test|example|invalid)$/.test(h)) return null
    x.hash = ''
    return x
  } catch (_e) { return null }
}
export function host(u: URL): string { return u.hostname.toLowerCase().replace(/^www\./, '') }

// Minimal robots.txt: the rules for every crawler (*). Longest match wins.
export function robotsAllows(txt: string, path: string): boolean {
  let applies = false, inAgents = false
  const rules: Array<{ allow: boolean; p: string }> = []
  for (const raw of txt.split(/\r?\n/)) {
    const m = raw.replace(/#.*/, '').match(/^\s*([a-z-]+)\s*:\s*(.*?)\s*$/i)
    if (!m) continue
    const k = m[1].toLowerCase()
    if (k === 'user-agent') { if (!inAgents) applies = false; inAgents = true; if (m[2] === '*') applies = true }
    else { inAgents = false; if (applies && (k === 'allow' || k === 'disallow') && m[2]) rules.push({ allow: k === 'allow', p: m[2] }) }
  }
  let best = { allow: true, n: -1 }
  for (const r of rules) {
    const re = new RegExp('^' + r.p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'))
    if (re.test(path) && (r.p.length > best.n || (r.p.length === best.n && r.allow))) best = { allow: r.allow, n: r.p.length }
  }
  return best.allow
}

export function toLines(html: string): string[] {
  const t = html.replace(/<(script|style|noscript|svg|form)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<a\b[^>]*href\s*=\s*["']mailto:([^"'?]+)[^>]*>/gi, (_m, e) => ' ' + e + ' ')
    .replace(/<\/?(p|div|li|tr|br|h[1-6]|section|article|dt|dd|ul|table)\b[^>]*>/gi, '\n').replace(/<\/t[dh]>/gi, ' | ').replace(/<[^>@]*>/g, ' ')
  return decode(t).split('\n').map((x) => x.replace(/\s+/g, ' ').trim()).filter(Boolean)
}
const PRI: Array<[RegExp, number]> = [[/housing|logement|habitation/, 10], [/public.?works|travaux|infrastructure|capital|operations|maintenance|water/, 8], [/staff|directory|personnel|employee|our.?team/, 7], [/department|services|contact|administration/, 4]]
export function linksFrom(html: string, base: URL): Array<{ url: string; score: number }> {
  const out = new Map<string, number>()
  const re = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]{0,300}?)<\/a>/gi
  let m: RegExpExecArray | null, n = 0
  while ((m = re.exec(html)) && n++ < 800) {
    const u = safeUrl(decode(m[1]), base.href)
    if (!u || host(u) !== host(base)) continue
    const s = (u.pathname + ' ' + m[2].replace(/<[^>]+>/g, ' ').slice(0, 80)).toLowerCase()
    if (/\.(pdf|jpe?g|png|docx?|xlsx?|zip|mp4)$|\/(news|events?|blog|category|tag|jobs?|careers?)(\/|$)|wp-json|\/feed|login/.test(u.pathname.toLowerCase())) continue
    const score = PRI.reduce((t, p) => t + (p[0].test(s) ? p[1] : 0), 0)
    if (score >= 4) out.set(u.href, Math.max(score, out.get(u.href) || 0))
  }
  return [...out].map(([url, score]) => ({ url, score })).sort((a, b) => b.score - a.score || (a.url < b.url ? -1 : 1))
}
// Only the lines around a relevant job title go to the model: cheaper, and the
// rest of the page can change without triggering a re-read.
const JOB = /housing|logement|habitation|public works|travaux publics|infrastructure|capital|water|maintenance|\bo ?& ?m\b|band (manager|administrator)|executive director|director of operations|\bcao\b/i
export function excerpt(lines: string[]): string {
  const keep = new Set<number>()
  lines.forEach((l, i) => { if (l.length < 200 && JOB.test(l)) for (let j = Math.max(0, i - 2); j <= Math.min(lines.length - 1, i + 4); j++) keep.add(j) })
  return [...keep].sort((a, b) => a - b).map((i) => lines[i].slice(0, 220)).join('\n').slice(0, 9000)
}

// Keep only people whose details are literally on the page. Anything the model
// added, guessed or reworded is dropped.
export function verifyPeople(raw: any, text: string): Person[] {
  const nt = ' ' + norm(text) + ' ', lower = text.toLowerCase(), dg = digits(text), out: Person[] = []
  for (const p of Array.isArray(raw) ? raw.slice(0, 40) : []) {
    if (!p || typeof p !== 'object' || !ROLES.includes(p.role)) continue
    const s = (v: unknown, n: number) => typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : ''
    let name = s(p.name, 80), ttl = s(p.title, 120), email = s(p.email, 120), phone = s(p.phone, 40)
    if (name && (norm(name).length < 4 || !nt.includes(' ' + norm(name) + ' '))) continue
    if (ttl && !nt.includes(' ' + norm(ttl) + ' ')) ttl = ''
    if (email && (!/^[^@\s<>]+@[^@\s<>]+\.[a-z]{2,}$/i.test(email) || !lower.includes(email.toLowerCase()))) email = ''
    if (phone && (phoneCore(phone).length < 10 || !dg.includes(phoneCore(phone)))) phone = ''
    if (!name && !email) continue
    if (/vacant|to be (filled|announced)|^tbd$/i.test(name)) continue
    out.push({ name: name || null, title: ttl || null, role: p.role, email: email || null, phone: phone || null })
  }
  return out
}

export type Finding = { kind: string; contact_id: string | null; payload: any; fingerprint: string }
export function compare(existing: any[], found: Person[]): { findings: Finding[]; seen: string[] } {
  const findings: Finding[] = [], seen: string[] = [], used = new Set<string>()
  for (const p of found) {
    const c = existing.find((x) => p.name && x.name && norm(x.name) === norm(p.name)) ||
      existing.find((x) => p.email && x.email && x.email.toLowerCase() === p.email.toLowerCase() && (!x.name || !p.name))
    if (!c) {
      const key = norm(p.name) || String(p.email).toLowerCase()
      if (used.has(key)) continue
      used.add(key)
      findings.push({ kind: 'new_contact', contact_id: null, payload: p, fingerprint: 'new:' + key })
      continue
    }
    if (used.has(c.id) || c.status === 'left') continue
    used.add(c.id); seen.push(c.id)
    const d: Record<string, { from: any; to: any }> = {}
    if (p.name && !c.name) d.name = { from: null, to: p.name }
    if (p.title && norm(p.title) !== norm(c.title)) d.title = { from: c.title ?? null, to: p.title }
    if (p.email && p.email.toLowerCase() !== String(c.email || '').toLowerCase()) d.email = { from: c.email ?? null, to: p.email }
    if (p.phone && phoneCore(p.phone) !== phoneCore(c.phone)) d.phone = { from: c.phone ?? null, to: p.phone }
    if (Object.keys(d).length) findings.push({ kind: 'contact_changed', contact_id: c.id, payload: d, fingerprint: 'chg:' + c.id + ':' + Object.keys(d).map((k) => k + '=' + norm(d[k].to)).join(';') })
  }
  return { findings, seen }
}
export function listed(name: string, text: string): boolean { return (' ' + norm(text) + ' ').includes(' ' + norm(name) + ' ') }
