// set-nation-secret - FN Hub control plane.
//
// Lets a super-admin set a nation's Anthropic API key (and other allowed Edge
// Function secrets) on that nation's OWN Supabase project via the Management
// API, from the admin portal. The key is written straight into the nation
// project's function secrets and is NEVER stored in full on the control plane
// or returned to the browser -- only a masked last-4 + timestamp is recorded on
// the nations row so the admin UI can show "key set".
//
// Deploy on the fnhub-platform project (JWT verification can stay ON or OFF;
// this function verifies the caller's token itself against super_admins):
//   supabase functions deploy set-nation-secret --project-ref <platform-ref>
//
// Secrets required on the platform project (auto-injected + one manual):
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SUPABASE_ANON_KEY  (auto)
//   SB_MGMT_TOKEN  - Supabase Management API token (same one provision-nation uses)
// Source ASCII-only.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') || ''
const SERVICE_KEY  = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || ''
const ANON_KEY     = Deno.env.get('SUPABASE_ANON_KEY') || ''
const MGMT_TOKEN   = Deno.env.get('SB_MGMT_TOKEN') || Deno.env.get('SUPABASE_MGMT_TOKEN') || ''
const MGMT_BASE    = 'https://api.supabase.com'

// Only these secret names may be set through this endpoint.
// - ANTHROPIC_API_KEY: the AI Assistant key card.
// - EMAIL_*/RESEND/SENDGRID: the Email tab's "Apply to project" button, so
//   email onboarding for a nation is one screen instead of a dashboard visit.
//   GRAPH_* is deliberately NOT settable here: those are a nation's own Entra
//   tenant credentials, provisioned by that tenant's admin in their dashboard.
// - SMS_*/TWILIO_*: the SMS & Portal tab's "Apply to project" button, so the
//   send-sms notification sender is set from the panel. These are the
//   NOTIFICATION sender only; the Contractor Portal LOGIN uses Supabase phone
//   auth (Twilio Verify), configured in the nation's dashboard, not here.
const ALLOWED = new Set([
  'ANTHROPIC_API_KEY',
  'EMAIL_PROVIDER', 'EMAIL_FROM', 'EMAIL_FROM_NAME', 'EMAIL_REPLY_TO', 'EMAIL_BRAND',
  'RESEND_API_KEY', 'SENDGRID_API_KEY',
  'SMS_PROVIDER', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN', 'SMS_FROM', 'TWILIO_MESSAGING_SERVICE_SID',
])
// Secrets that are credentials (enforce a minimum length); the rest are plain
// config values ('resend', 'twilio', an email address, a phone number) that
// just need to be non-empty.
const KEY_LIKE = new Set(['ANTHROPIC_API_KEY', 'RESEND_API_KEY', 'SENDGRID_API_KEY', 'TWILIO_ACCOUNT_SID', 'TWILIO_AUTH_TOKEN'])

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}
const SUB_RE = /^[a-z0-9](?:[a-z0-9-]{0,40}[a-z0-9])?$/
function refFromUrl(url: string): string {
  const m = /^https?:\/\/([a-z0-9-]+)\.supabase\.co/i.exec(String(url || '').trim())
  return m ? m[1] : ''
}
async function authorizeSuperAdmin(admin: any, token: string): Promise<string | null> {
  if (!token) return null
  let email = ''
  try {
    const r = await fetch(SUPABASE_URL + '/auth/v1/user', { headers: { apikey: ANON_KEY, Authorization: 'Bearer ' + token } })
    if (!r.ok) return null
    const u = await r.json()
    email = String((u && u.email) || '').toLowerCase()
  } catch (_e) { return null }
  if (!email) return null
  const { data } = await admin.from('super_admins').select('email').ilike('email', email).limit(1)
  return (data && data.length) ? email : null
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST')    return json({ error: 'method_not_allowed' }, 405)
  if (!SUPABASE_URL || !SERVICE_KEY) return json({ error: 'not_configured' }, 500)
  if (!MGMT_TOKEN) return json({ error: 'SB_MGMT_TOKEN not set on the platform project' }, 500)

  const admin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '')
  const caller = await authorizeSuperAdmin(admin, token)
  if (!caller) return json({ error: 'forbidden' }, 403)

  let body: any = {}
  try { body = await req.json() } catch (_e) { return json({ error: 'bad_json' }, 400) }

  // Platform-self target: set the PLATFORM project's OWN ANTHROPIC_API_KEY (the
  // key scrape-travel-rates + platform-assist read). Only that one secret is
  // allowed on this path; it writes to the platform project's own ref derived
  // from this function's SUPABASE_URL, so the admin panel can manage it without
  // a Supabase dashboard visit. No subdomain / nation marker.
  if (body.target === 'platform') {
    const pname = String(body.name || 'ANTHROPIC_API_KEY').trim()
    const pval  = String(body.value || '')
    if (pname !== 'ANTHROPIC_API_KEY') return json({ error: 'secret_not_allowed', name: pname }, 400)
    if (!pval || pval.length < 8) return json({ error: 'missing_or_short_value', name: pname }, 400)
    const pref = refFromUrl(SUPABASE_URL)
    if (!pref) return json({ error: 'platform_ref_unresolved' }, 500)
    const pres = await fetch(MGMT_BASE + '/v1/projects/' + pref + '/secrets', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + MGMT_TOKEN, 'Content-Type': 'application/json' },
      body: JSON.stringify([{ name: pname, value: pval }]),
    })
    if (!pres.ok) {
      const t = await pres.text().catch(() => '')
      return json({ error: 'mgmt_set_secret_failed', status: pres.status, detail: t.slice(0, 300) }, 502)
    }
    try {
      await admin.from('platform_audit').insert({ action: 'platform_ai_key_set', subdomain: '__platform__', detail: 'ANTHROPIC_API_KEY set by ' + caller + ' (...' + pval.slice(-4) + ')' })
    } catch (_e) { /* best-effort */ }
    return json({ ok: true, target: 'platform', last4: pval.slice(-4) })
  }

  const sub = String(body.subdomain || '').trim().toLowerCase()
  if (!SUB_RE.test(sub)) return json({ error: 'bad_subdomain' }, 400)

  // Read-only status: which of the panel-manageable secret NAMES already exist
  // on the nation project, so the SMS/Email cards can reflect a setup done
  // directly in the Supabase dashboard. The Management API response is reduced
  // to names server-side -- secret VALUES are never returned to the browser.
  if (body.action === 'status') {
    const { data: srows } = await admin.from('nations').select('subdomain, supabase_url').eq('subdomain', sub).limit(1)
    const snation = srows && srows[0]
    if (!snation) return json({ error: 'nation_not_found' }, 404)
    const sref = refFromUrl(snation.supabase_url || '')
    if (!sref) return json({ error: 'nation_has_no_project' }, 400)
    const lr = await fetch(MGMT_BASE + '/v1/projects/' + sref + '/secrets', {
      headers: { Authorization: 'Bearer ' + MGMT_TOKEN },
    })
    if (!lr.ok) {
      const t = await lr.text().catch(() => '')
      return json({ error: 'mgmt_list_secrets_failed', status: lr.status, detail: t.slice(0, 200) }, 502)
    }
    let list: any[] = []
    try { list = await lr.json() } catch (_e) { list = [] }
    const VISIBLE = new Set<string>(ALLOWED)
    for (const g of ['GRAPH_TENANT_ID', 'GRAPH_CLIENT_ID', 'GRAPH_CLIENT_SECRET', 'GRAPH_FROM_USER']) VISIBLE.add(g)
    const setNames = (Array.isArray(list) ? list : [])
      .map((s: any) => String((s && s.name) || ''))
      .filter((nm: string) => VISIBLE.has(nm))
      .sort()
    // NOTE: the Management API list endpoint returns a SHA-256 DIGEST in each
    // secret's value field, never the plaintext -- secrets cannot be read back
    // out of a project, even by the owner. So real values for display come
    // from the registry marker nations.sms (written by this function's apply
    // path below; non-secret sender config only), not from the project.
    let smsConfig: Record<string, unknown> | null = null
    try {
      const { data: nrows, error: nerr } = await admin.from('nations').select('sms').eq('subdomain', sub).limit(1)
      if (!nerr && nrows && nrows.length && nrows[0].sms && typeof nrows[0].sms === 'object') smsConfig = nrows[0].sms
    } catch (_e) { /* column may not exist yet -- fail soft */ }
    // Proof-of-save: the panel's own last SMS apply, from the audit trail this
    // function already writes (names + caller only, never values). Lets the
    // card answer "did my Apply land?" even though fields never echo values.
    let smsLast: { at: string; detail: string } | null = null
    try {
      const { data: arows } = await admin.from('platform_audit')
        .select('created_at, detail')
        .eq('subdomain', sub)
        .eq('action', 'nation_sms_secrets_set')
        .order('created_at', { ascending: false })
        .limit(1)
      if (arows && arows.length) smsLast = { at: String(arows[0].created_at || ''), detail: String(arows[0].detail || '') }
    } catch (_e) { /* best-effort */ }
    return json({ ok: true, subdomain: sub, set_names: setNames, sms_config: smsConfig, sms_last_applied: smsLast })
  }

  // Accept a single { name, value } (the AI-key card) or a batch
  // { secrets: [{ name, value }, ...] } (the Email tab's Apply button).
  let entries: Array<{ name: string; value: string }>
  if (Array.isArray(body.secrets)) {
    entries = body.secrets.map((s: any) => ({ name: String((s && s.name) || '').trim(), value: String((s && s.value) || '') }))
  } else {
    entries = [{ name: String(body.name || 'ANTHROPIC_API_KEY').trim(), value: String(body.value || '') }]
  }
  if (!entries.length || entries.length > 10) return json({ error: 'bad_secret_count' }, 400)
  for (const e of entries) {
    if (!ALLOWED.has(e.name)) return json({ error: 'secret_not_allowed', name: e.name }, 400)
    if (!e.value) return json({ error: 'missing_value', name: e.name }, 400)
    if (KEY_LIKE.has(e.name) && e.value.length < 8) return json({ error: 'missing_or_short_value', name: e.name }, 400)
  }

  // Resolve the nation's project ref from the registry.
  const { data: rows } = await admin.from('nations').select('subdomain, supabase_url').eq('subdomain', sub).limit(1)
  const nation = rows && rows[0]
  if (!nation) return json({ error: 'nation_not_found' }, 404)
  const ref = refFromUrl(nation.supabase_url || '')
  if (!ref) return json({ error: 'nation_has_no_project' }, 400)

  // Set the secret(s) on the nation's project via the Management API.
  const setRes = await fetch(MGMT_BASE + '/v1/projects/' + ref + '/secrets', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + MGMT_TOKEN, 'Content-Type': 'application/json' },
    body: JSON.stringify(entries),
  })
  if (!setRes.ok) {
    const t = await setRes.text().catch(() => '')
    return json({ error: 'mgmt_set_secret_failed', status: setRes.status, detail: t.slice(0, 300) }, 502)
  }

  // Record a masked marker on the nations row (never the full key) - AI key only.
  const aiEntry = entries.find((e) => e.name === 'ANTHROPIC_API_KEY')
  const last4 = aiEntry ? aiEntry.value.slice(-4) : ''
  if (aiEntry) {
    try {
      await admin.from('nations').update({ ai_key_last4: last4, ai_key_updated_at: new Date().toISOString() }).eq('subdomain', sub)
    } catch (_e) { /* marker is best-effort */ }
  }

  // Registry marker for the NON-SECRET sender config (nations.sms jsonb), so
  // the SMS card can display/prefill real values later -- the project itself
  // only ever returns digests. Credentials (SID/token) are never recorded.
  const smsFrom = entries.find((e) => e.name === 'SMS_FROM')
  const smsMsvc = entries.find((e) => e.name === 'TWILIO_MESSAGING_SERVICE_SID')
  const smsSid  = entries.find((e) => e.name === 'TWILIO_ACCOUNT_SID')
  if (smsFrom || smsMsvc || smsSid) {
    try {
      // Merge over the existing marker so applying just the SID (or just the
      // number) never wipes the other recorded fields.
      let prev: Record<string, unknown> = {}
      try {
        const { data: prows, error: perr } = await admin.from('nations').select('sms').eq('subdomain', sub).limit(1)
        if (!perr && prows && prows.length && prows[0].sms && typeof prows[0].sms === 'object') prev = prows[0].sms
      } catch (_e) { /* ignore */ }
      const marker: Record<string, unknown> = { ...prev, provider: 'twilio', updated_at: new Date().toISOString(), updated_by: caller }
      if (smsFrom) marker.from = smsFrom.value
      if (smsMsvc) marker.messaging_service_sid = smsMsvc.value
      if (smsSid)  marker.sid_last4 = smsSid.value.slice(-4)   // masked marker only, never the SID
      await admin.from('nations').update({ sms: marker }).eq('subdomain', sub)
    } catch (_e) { /* column may not exist yet -- marker is best-effort */ }
  }

  // Audit (best-effort). Never the values - only which names were set.
  const names = entries.map((e) => e.name).join(', ')
  const isSms = entries.some((e) => e.name === 'SMS_PROVIDER' || e.name.indexOf('TWILIO_') === 0)
  const auditAction = aiEntry ? 'nation_ai_key_set' : (isSms ? 'nation_sms_secrets_set' : 'nation_email_secrets_set')
  try {
    await admin.from('platform_audit').insert({
      action: auditAction,
      subdomain: sub,
      detail: names + ' set by ' + caller + (last4 ? ' (...' + last4 + ')' : ''),
    })
  } catch (_e) { /* ignore */ }

  return json({ ok: true, subdomain: sub, ref, applied: entries.map((e) => e.name), last4 })
})
