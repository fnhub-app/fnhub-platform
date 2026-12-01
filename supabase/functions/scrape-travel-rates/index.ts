// ============================================================================
// scrape-travel-rates - fetch the current NJC Travel Directive rates.
//
// A super-admin, read-only helper for the control plane (admin.fnhub.app). It
// fetches the National Joint Council (NJC) Travel Directive appendix pages
// (kilometric rates + daily meal allowances), strips them to text, and uses
// Claude to extract a structured rate schedule:
//   { kilometric: [{ jurisdiction, cents_per_km }], meals: {breakfast, lunch,
//     dinner, incidentals}, effective_date, source_url, notes }
//
// It DOES NOT write to the database. The admin reviews the returned figures in
// the Travel rate schedule card (Pricing) and clicks Save, which persists the
// platform_travel_rates row. This keeps the scrape read-only and auditable.
//
// Auth: a valid Supabase user JWT AND the caller is a platform super-admin
// (checked against the control-plane `super_admins` table with the service
// role). Non-admins are refused. Deployed to the PLATFORM project with JWT
// verify ON. Only secret beyond the auto-injected ones is ANTHROPIC_API_KEY.
// Source MUST stay ASCII-only.
//
// Deploy: deploy-platform-functions.yml (platform project).
// ============================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ANTHROPIC_KEY        = Deno.env.get('ANTHROPIC_API_KEY')
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')
const SUPABASE_ANON_KEY    = Deno.env.get('SUPABASE_ANON_KEY')
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

const MODEL = 'claude-sonnet-5-5'

// NJC Travel Directive appendices: kilometric rates (Appendix B) and daily meal
// allowances (Appendix C). The version path changes when NJC republishes, so the
// client may pass `urls` to override these; a 404 here just means the admin
// should paste the current appendix URL into the card and retry.
const DEFAULT_URLS = [
  'https://www.njc-cnm.gc.ca/directive/d10/v238/s659/en',  // Appendix B - Kilometric Rates
  'https://www.njc-cnm.gc.ca/directive/d10/v238/s660/en',  // Appendix C - Meal Allowances (Canada)
]

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// Only fetch the NJC site (SSRF guard: the model/client cannot point this at an
// arbitrary host). Returns a trimmed, tag-stripped text slice.
function isNjcUrl(u: string): boolean {
  try {
    const url = new URL(u)
    return url.protocol === 'https:' && (url.hostname === 'www.njc-cnm.gc.ca' || url.hostname === 'njc-cnm.gc.ca')
  } catch (_e) { return false }
}

function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&cent;/gi, 'cents')
    .replace(/&#162;/g, 'cents')
    .replace(/\s+/g, ' ')
    .trim()
}

async function callClaude(system: string, userText: string): Promise<{ ok: boolean; status: number; text: string }> {
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_KEY!,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2000,
      system: system,
      messages: [{ role: 'user', content: userText }],
    }),
  })
  let data: Record<string, unknown> = {}
  try { data = await r.json() } catch (_e) { data = {} }
  let text = ''
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const blocks: any[] = Array.isArray((data as any).content) ? (data as any).content : []
    text = blocks.filter((b) => b && b.type === 'text').map((b) => String(b.text || '')).join('\n').trim()
  } catch (_e) { text = '' }
  return { ok: r.ok, status: r.status, text }
}

// Pull the first JSON object out of a model reply (it may wrap it in prose/fences).
function extractJson(text: string): Record<string, unknown> | null {
  if (!text) return null
  let s = text.trim()
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/i)
  if (fence) s = fence[1].trim()
  const a = s.indexOf('{'), b = s.lastIndexOf('}')
  if (a === -1 || b === -1 || b <= a) return null
  try { return JSON.parse(s.slice(a, b + 1)) } catch (_e) { return null }
}

const SYSTEM = [
  'You extract the National Joint Council (NJC) Travel Directive rates from the fetched Government of Canada page text provided by the user.',
  'Return ONLY a JSON object, no prose, with this exact shape:',
  '{"kilometric":[{"jurisdiction":"Ontario","cents_per_km":61.0}, ...],"meals":{"breakfast":24.00,"lunch":24.30,"dinner":59.60,"incidentals":17.80},"effective_date":"YYYY-MM-DD","notes":""}',
  'Rules:',
  '- kilometric: one entry per Canadian province/territory found, cents_per_km is a NUMBER in cents (e.g. 61.0), not a string, no currency symbol.',
  '- Use full province/territory names (Ontario, Quebec, British Columbia, Northwest Territories, ...).',
  '- meals: the Canada daily meal allowance - breakfast, lunch, dinner and the daily incidental-expense allowance, as NUMBERS in Canadian dollars. If the page shows meals but not incidentals (or vice versa), include only what is present.',
  '- effective_date: the date the rates take effect, as YYYY-MM-DD, if the page states one; otherwise omit it.',
  '- Only include a field you actually found in the text. If the page does not contain kilometric rates, return an empty kilometric array; same for meals. Do not invent figures.',
  '- notes: a short free-text note if something is ambiguous (e.g. "meals page not included"), else an empty string.',
].join('\n')

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  try {
    if (!ANTHROPIC_KEY) return json({ error: 'ANTHROPIC_API_KEY secret not set on the platform project' }, 500)
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return json({ error: 'Supabase env not configured' }, 500)

    const authHeader = req.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'Missing or malformed Authorization header' }, 401)
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHeader } } })
    const { data: { user }, error: authErr } = await userClient.auth.getUser()
    if (authErr || !user) return json({ error: 'Please sign in.' }, 401)

    // Gate strictly to platform super-admins.
    const email = (user.email || '').toLowerCase()
    let isAdmin = false
    if (email && SUPABASE_SERVICE_KEY) {
      const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
      const { data: rows } = await admin.from('super_admins').select('email').ilike('email', email).limit(1)
      isAdmin = !!(rows && rows.length)
    }
    if (!isAdmin) return json({ error: 'Admin access required.' }, 403)

    let body: Record<string, unknown> = {}
    try { body = await req.json() } catch (_e) { body = {} }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const reqUrls = Array.isArray((body as any).urls) ? (body as any).urls.map((u: unknown) => String(u || '')) : []
    const urls = (reqUrls.length ? reqUrls : DEFAULT_URLS).filter(isNjcUrl).slice(0, 4)
    if (!urls.length) return json({ error: 'No valid NJC URL to fetch (only www.njc-cnm.gc.ca is allowed).' }, 400)

    // Fetch each page (best-effort) and concatenate the stripped text.
    const fetched: string[] = []
    const used: string[] = []
    const failed: string[] = []
    for (const u of urls) {
      try {
        const resp = await fetch(u, { headers: { 'User-Agent': 'NationPathways-RateCheck/1.0', 'Accept': 'text/html' } })
        if (!resp.ok) { failed.push(u + ' (HTTP ' + resp.status + ')'); continue }
        const html = await resp.text()
        const text = htmlToText(html).slice(0, 18000)   // bound tokens
        if (text) { fetched.push('SOURCE: ' + u + '\n' + text); used.push(u) }
      } catch (e) { failed.push(u + ' (' + String((e as Error)?.message || e).slice(0, 80) + ')') }
    }
    if (!fetched.length) return json({ error: 'Could not fetch the NJC page(s). They may have moved - paste the current appendix URL and retry.', failed }, 502)

    const res = await callClaude(SYSTEM, fetched.join('\n\n----\n\n'))
    if (!res.ok) { console.error('[scrape-travel-rates] upstream ' + res.status) ; return json({ error: 'Rate extraction is temporarily unavailable. Please try again shortly.' }, 502) }
    const parsed = extractJson(res.text)
    if (!parsed) return json({ error: 'Could not read rates from the page. Paste the current NJC appendix URL and retry.', failed }, 422)

    // Normalize + bound the result; the admin reviews before saving.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const p: any = parsed
    const kilometric = Array.isArray(p.kilometric) ? p.kilometric
      .map((k: Record<string, unknown>) => ({ jurisdiction: String(k.jurisdiction || '').slice(0, 60), cents_per_km: Number(k.cents_per_km) }))
      .filter((k: { jurisdiction: string; cents_per_km: number }) => k.jurisdiction && isFinite(k.cents_per_km) && k.cents_per_km > 0)
      .slice(0, 20) : []
    const m = (p.meals && typeof p.meals === 'object') ? p.meals : {}
    const meals: Record<string, number> = {}
    for (const key of ['breakfast', 'lunch', 'dinner', 'incidentals']) {
      const val = Number(m[key])
      if (isFinite(val) && val > 0) meals[key] = Math.round(val * 100) / 100
    }
    const effective_date = (typeof p.effective_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(p.effective_date)) ? p.effective_date : ''

    return json({
      ok: true,
      kilometric,
      meals,
      effective_date,
      source_url: used[0] || '',
      sources: used,
      failed,
      notes: String(p.notes || '').slice(0, 300),
      scraped_at: new Date().toISOString(),
    })
  } catch (e) {
    return json({ error: 'scrape-travel-rates failed', detail: String((e as Error)?.message || e).slice(0, 300) }, 500)
  }
})
