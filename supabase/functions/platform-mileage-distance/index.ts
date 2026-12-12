// ============================================================================
// platform-mileage-distance - work out the driving distance between a start and
// an end address for the Bookkeeping Vehicle & mileage tab.
//
// POST { start, end }  ->  { ok: true, km, method, approx?, startLabel, endLabel, note }
//   method 'route'    -> road distance (OSM Nominatim geocode + OSRM route).
//                        approx:true when a town-level fallback was used for an
//                        address whose exact street was not in OpenStreetMap.
//   method 'estimate' -> a Claude AI estimate, used only when an address cannot
//                        be geocoded or routed; the client flags it approximate.
//   422 with a message naming the address(es) that could not be located.
//
// km is the ONE-WAY distance. The client doubles it when "Round trip" is ticked.
//
// Open-data / OCAP-aligned: Nominatim for geocoding (biased to Canada, with a
// town-level fallback so rural / on-reserve addresses still resolve), OSRM for
// the road route. No Google. No user identity is sent - only the typed
// addresses. ANTHROPIC_API_KEY powers the estimate fallback only.
//
// Auth: valid Supabase user JWT AND platform super-admin (control-plane
// super_admins table, service role). Non-admins refused. Deployed to the
// PLATFORM project, JWT verify ON. Source MUST stay ASCII-only.
//
// Deploy: deploy-platform-functions.yml (platform project).
// ============================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ANTHROPIC_KEY        = Deno.env.get('ANTHROPIC_API_KEY')
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')
const SUPABASE_ANON_KEY    = Deno.env.get('SUPABASE_ANON_KEY')
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

const MODEL      = 'claude-sonnet-4-6'
const UA         = 'NationPathways-Bookkeeping/1.0 (mileage distance)'
const MAX_ADDR   = 300
const FETCH_MS   = 10000
const GAP_MS     = 350   // polite spacing between Nominatim calls (max ~1/sec policy)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}
function round1(n: number): number { return Math.round(n * 10) / 10 }
function sleep(ms: number): Promise<void> { return new Promise((r) => setTimeout(r, ms)) }

async function timedFetch(url: string, opts: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), FETCH_MS)
  try { return await fetch(url, { ...opts, signal: ctrl.signal }) }
  finally { clearTimeout(t) }
}

// Progressive candidate queries for one address, most specific first. Each is
// biased to Canada. The fallbacks drop the street so a town/community name still
// resolves when the exact street is not in OpenStreetMap (common for rural /
// on-reserve roads).
function geocodeCandidates(addr: string): string[] {
  const a = addr.trim()
  const seen: Record<string, boolean> = {}
  const out: string[] = []
  const add = (s: string) => { const q = (/canada/i.test(s) ? s : s + ', Canada').trim(); if (q && !seen[q.toLowerCase()]) { seen[q.toLowerCase()] = true; out.push(q) } }
  add(a)                                  // full address
  const noNum = a.replace(/^\s*\d+[-\s]+/, '')
  if (noNum !== a) add(noNum)             // drop a leading house number
  if (a.indexOf(',') >= 0) add(a.slice(a.indexOf(',') + 1).trim())  // part after first comma (town, prov)
  const words = a.replace(/,/g, ' ').split(/\s+/).filter(Boolean)
  if (words.length >= 3) add(words.slice(-3).join(' '))  // trailing town + province guess
  if (words.length >= 2) add(words.slice(-2).join(' '))
  return out.slice(0, 5)
}

async function nominatimOne(q: string): Promise<{ lat: number; lon: number; label: string } | null> {
  const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&countrycodes=ca&addressdetails=1&q=' + encodeURIComponent(q)
  try {
    const r = await timedFetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } })
    if (!r.ok) return null
    const rows = await r.json()
    if (!Array.isArray(rows) || !rows.length) return null
    const lat = parseFloat(rows[0].lat), lon = parseFloat(rows[0].lon)
    if (!isFinite(lat) || !isFinite(lon)) return null
    return { lat, lon, label: String(rows[0].display_name || q) }
  } catch (_e) { return null }
}

// Geocode one address, trying the candidates in order. level 'exact' = the full
// address matched; 'approx' = a town-level fallback matched.
async function geocode(addr: string): Promise<{ lat: number; lon: number; label: string; level: string } | null> {
  const cands = geocodeCandidates(addr)
  for (let i = 0; i < cands.length; i++) {
    if (i > 0) await sleep(GAP_MS)
    const hit = await nominatimOne(cands[i])
    if (hit) return { lat: hit.lat, lon: hit.lon, label: hit.label, level: i === 0 ? 'exact' : 'approx' }
  }
  return null
}

// Road distance in km between two points via the OSRM public router.
async function route(a: { lat: number; lon: number }, b: { lat: number; lon: number }): Promise<number | null> {
  const url = 'https://router.project-osrm.org/route/v1/driving/' +
    a.lon + ',' + a.lat + ';' + b.lon + ',' + b.lat + '?overview=false&alternatives=false&steps=false'
  try {
    const r = await timedFetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } })
    if (!r.ok) return null
    const d = await r.json()
    const meters = d && d.routes && d.routes[0] && d.routes[0].distance
    if (typeof meters !== 'number' || !isFinite(meters) || meters <= 0) return null
    return meters / 1000
  } catch (_e) { return null }
}

// Fallback: ask Claude for a best-estimate one-way driving distance.
async function estimate(start: string, end: string): Promise<{ km: number; note: string } | null> {
  if (!ANTHROPIC_KEY) return null
  const tool = {
    name: 'report_distance',
    description: 'Report the estimated one-way driving distance between the two places.',
    input_schema: {
      type: 'object',
      properties: {
        km:    { type: ['number', 'null'], description: 'Estimated one-way driving distance in kilometres, or null if the places cannot be identified.' },
        basis: { type: 'string', description: 'One short line on how the estimate was made or why it is uncertain.' },
      },
      required: ['km'],
    },
  }
  const prompt = 'Estimate the one-way driving distance, in kilometres, by road between these two places ' +
    '(both are in Canada unless stated otherwise). Use your knowledge of Canadian geography, First Nations ' +
    'communities and road networks. If a place lacks a town but names a community or region you recognize, ' +
    'use that. If you truly cannot identify a place, return null for km and say so in basis.\n\n' +
    'Start: ' + start + '\nEnd: ' + end
  try {
    const r = await timedFetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': ANTHROPIC_KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({
        model: MODEL, max_tokens: 300,
        tools: [tool], tool_choice: { type: 'tool', name: 'report_distance' },
        messages: [{ role: 'user', content: prompt }],
      }),
    })
    if (!r.ok) return null
    const d = await r.json()
    const block = Array.isArray(d.content) ? d.content.find((c: Record<string, unknown>) => c.type === 'tool_use') : null
    const inp = block && (block as Record<string, unknown>).input as Record<string, unknown>
    const km = inp && typeof inp.km === 'number' && isFinite(inp.km as number) ? inp.km as number : null
    if (km === null || km <= 0) return null
    return { km, note: String((inp && inp.basis) || '') }
  } catch (_e) { return null }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return json({ error: 'Supabase env not configured' }, 500)

    const authHeader = req.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'Missing Authorization header' }, 401)
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHeader } } })
    const { data: { user }, error: authErr } = await userClient.auth.getUser()
    if (authErr || !user) return json({ error: 'Please sign in.' }, 401)
    const email = (user.email || '').toLowerCase()
    let isAdmin = false
    if (email && SUPABASE_SERVICE_KEY) {
      const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
      const { data: rows } = await admin.from('super_admins').select('email').ilike('email', email).limit(1)
      isAdmin = !!(rows && rows.length)
    }
    if (!isAdmin) return json({ error: 'Admin access required.' }, 403)

    const body = await req.json()
    const start = String(body.start || '').trim().slice(0, MAX_ADDR)
    const end   = String(body.end || '').trim().slice(0, MAX_ADDR)
    if (!start || !end) return json({ error: 'Enter both a start and an end address.' }, 400)

    // Primary: geocode both ends (Canada-biased, town-level fallback) and ask
    // OSRM for the real road distance. Sequential to respect Nominatim's policy.
    const ga = await geocode(start)
    const gb = await geocode(end)
    if (ga && gb) {
      const km = await route(ga, gb)
      if (km !== null) {
        const approx = ga.level !== 'exact' || gb.level !== 'exact'
        return json({ ok: true, km: round1(km), method: 'route', approx: approx,
          startLabel: ga.label, endLabel: gb.label,
          note: approx ? 'Town-level match - confirm the kilometres.' : 'Road distance from open mapping data.' })
      }
    }

    // Fallback: a flagged AI estimate when an address could not be resolved.
    const est = await estimate(start, end)
    if (est) {
      return json({ ok: true, km: round1(est.km), method: 'estimate', approx: true,
        startLabel: ga ? ga.label : start, endLabel: gb ? gb.label : end,
        note: est.note || 'Estimated - confirm the kilometres against your odometer.' })
    }

    // Name the address(es) that could not be located so the user knows what to fix.
    const bad: string[] = []
    if (!ga) bad.push('start')
    if (!gb) bad.push('end')
    const which = bad.length === 2 ? 'both addresses' : ('the ' + bad[0] + ' address')
    return json({ error: 'Could not locate ' + which + '. Add the town and province (e.g. "..., Constance Lake, ON"), or enter the kilometres by hand.' }, 422)
  } catch (e) {
    return json({ error: 'Distance lookup failed: ' + String((e && (e as Error).message) || e) }, 500)
  }
})
