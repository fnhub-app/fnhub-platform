// ============================================================================
// platform-mileage-distance - work out the driving distance between a start and
// an end address for the Bookkeeping Vehicle & mileage tab.
//
// POST { start, end }  ->  { ok: true, km, method, startLabel, endLabel, note }
//   method 'route'    -> real road distance (OSM Nominatim geocode + OSRM route)
//   method 'estimate' -> a Claude AI estimate, used only when an address cannot
//                        be geocoded or routed; the client flags it as approximate.
//
// km is the ONE-WAY distance. The client doubles it when "Round trip" is ticked.
//
// Mapping services (OCAP-friendly, no API key, same choice as the nation app's
// unit geocoder): Nominatim for geocoding, OSRM public router for the road
// route. No user identity is sent - only the address strings the user typed.
//
// Auth: valid Supabase user JWT AND platform super-admin (control-plane
// super_admins table, service role). Non-admins refused. Deployed to the
// PLATFORM project, JWT verify ON. ANTHROPIC_API_KEY (already set for the other
// platform AI functions) powers the estimate fallback only. Source MUST stay
// ASCII-only.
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
const FETCH_MS   = 12000

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}
function round1(n: number): number { return Math.round(n * 10) / 10 }

async function timedFetch(url: string, opts: RequestInit = {}): Promise<Response> {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), FETCH_MS)
  try { return await fetch(url, { ...opts, signal: ctrl.signal }) }
  finally { clearTimeout(t) }
}

// Geocode one address string to { lat, lon, label } via OSM Nominatim.
async function geocode(addr: string): Promise<{ lat: number; lon: number; label: string } | null> {
  const url = 'https://nominatim.openstreetmap.org/search?format=json&limit=1&q=' + encodeURIComponent(addr)
  try {
    const r = await timedFetch(url, { headers: { 'User-Agent': UA, 'Accept': 'application/json' } })
    if (!r.ok) return null
    const rows = await r.json()
    if (!Array.isArray(rows) || !rows.length) return null
    const lat = parseFloat(rows[0].lat), lon = parseFloat(rows[0].lon)
    if (!isFinite(lat) || !isFinite(lon)) return null
    return { lat, lon, label: String(rows[0].display_name || addr) }
  } catch (_e) { return null }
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
    '(both are in Canada unless stated otherwise). Use your knowledge of Canadian geography and road ' +
    'networks. If you cannot identify a place, return null for km and say so in basis.\n\n' +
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

    // Primary: geocode both ends and ask OSRM for the real road distance.
    const [ga, gb] = await Promise.all([geocode(start), geocode(end)])
    if (ga && gb) {
      const km = await route(ga, gb)
      if (km !== null) {
        return json({ ok: true, km: round1(km), method: 'route',
          startLabel: ga.label, endLabel: gb.label,
          note: 'Road distance from mapping data.' })
      }
    }

    // Fallback: a flagged AI estimate when an address could not be resolved.
    const est = await estimate(start, end)
    if (est) {
      return json({ ok: true, km: round1(est.km), method: 'estimate',
        startLabel: ga ? ga.label : start, endLabel: gb ? gb.label : end,
        note: est.note || 'Estimated - confirm the kilometres against your odometer.' })
    }

    return json({ error: 'Could not work out the distance. Check the addresses, or enter the kilometres by hand.' }, 422)
  } catch (e) {
    return json({ error: 'Distance lookup failed: ' + String((e && (e as Error).message) || e) }, 500)
  }
})
