// ============================================================================
// funding-programs - the housing funding catalogue for the Funding module.
//
// The program facts are maintained on the public Nation Pathways website
// (housing-funding/programs.json + guides.json, reviewed monthly). This function
// fetches both, keeps only the fields the app shows, and caches them in memory.
// It sends NOTHING about the nation or the caller to the website, and has no
// database writes and no AI.
//
// Auth: a valid Supabase user JWT AND an active staff row. JWT verify ON
// (deploy-supabase-functions.yml). No secrets beyond the auto-injected ones.
// Source MUST stay ASCII-only.
// ============================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || ''
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY') || ''
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''

const BASE       = 'https://nationpathways.com/housing-funding/'
const CACHE_MS   = 6 * 60 * 60 * 1000
const TIMEOUT_MS = 8000

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

const PROGRAM_FIELDS = ['id', 'group', 'name', 'funder', 'url', 'summary', 'who', 'amount', 'where',
  'kind', 'uses', 'regions', 'status', 'deadline', 'deadline_for', 'checked']
const GUIDE_FIELDS = ['can', 'cannot', 'amount', 'who', 'when', 'need', 'how', 'sources', 'checked']

function pick(src: any, fields: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  for (const f of fields) if (src && src[f] !== undefined && src[f] !== null) out[f] = src[f]
  return out
}

async function getJson(file: string): Promise<any> {
  const r = await fetch(BASE + file, { signal: AbortSignal.timeout(TIMEOUT_MS), headers: { Accept: 'application/json' } })
  if (!r.ok) throw new Error(file + ' returned ' + r.status)
  return await r.json()
}

let cache: { at: number; body: Record<string, unknown> } | null = null

async function catalogue(): Promise<Record<string, unknown>> {
  if (cache && Date.now() - cache.at < CACHE_MS) return cache.body
  try {
    const [p, g] = await Promise.all([getJson('programs.json'), getJson('guides.json')])
    const programs = (Array.isArray(p && p.programs) ? p.programs : [])
      .filter((x: any) => x && typeof x.id === 'string' && typeof x.name === 'string')
      .map((x: any) => pick(x, PROGRAM_FIELDS))
    if (!programs.length) throw new Error('programs.json has no programs')
    const guides: Record<string, unknown> = {}
    for (const x of programs) {
      const guide = g && g[x.id as string]
      if (guide) guides[x.id as string] = pick(guide, GUIDE_FIELDS)
    }
    cache = { at: Date.now(), body: { updated: p.updated || null, programs, guides } }
    return cache.body
  } catch (e) {
    // An older copy is still useful; the app shows the date it was updated.
    if (cache) { console.warn('[funding-programs] using the cached copy:', e); return cache.body }
    throw e
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405)
  if (!SUPABASE_URL || !ANON_KEY || !SERVICE_KEY) return json({ error: 'not_configured' }, 500)

  const auth = req.headers.get('Authorization') || ''
  if (!auth.startsWith('Bearer ')) return json({ error: 'Please sign in.' }, 401)
  const { data: { user } } = await createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } } }).auth.getUser()
  const email = (user?.email || '').toLowerCase()
  if (!email) return json({ error: 'Please sign in.' }, 401)
  const { data: rows } = await createClient(SUPABASE_URL, SERVICE_KEY).from('staff')
    .select('email').ilike('email', email.replace(/[\\%_]/g, '\\$&')).eq('is_active', true).limit(1)
  if (!rows || !rows.length) return json({ error: 'Staff access required.' }, 403)

  try {
    return json(await catalogue())
  } catch (e) {
    console.error('[funding-programs]', e)
    return json({ error: 'The funding list could not be loaded right now.' }, 502)
  }
})
