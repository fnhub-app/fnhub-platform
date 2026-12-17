// ============================================================================
// staff-text-code - texted one-time codes for STAFF (per nation).
//
// Signed out (the sign-in page sends the project ANON key as the bearer):
//   { action: 'status' }                -> { ok, available }
//   { action: 'request', email }        -> { ok: true } for every well-formed
//       request, whether or not the email or a mobile is on file. The work runs
//       after the response, so timing does not reveal it either.
//   { action: 'verify', email, code }   -> { ok, token_hash } (a single-use
//       Supabase recovery token the page exchanges for a reset session), or one
//       generic error for a wrong, expired or used code.
//
// Signed in (the staff member's own JWT):
//   { action: 'mobile_start', phone, password }   text a code to a new number
//   { action: 'mobile_verify', code, opt_in }     save the confirmed number
//   { action: 'mobile_alerts', opt_in }           turn text alerts on or off
//   { action: 'mobile_remove' }                   take the number off file
//   staff rows are only writable by the ED tier, so these four save the
//   caller's OWN mobile fields with the service role and nothing else.
//   A new number needs the current password: it can later reset that password,
//   so an unlocked computer must not be enough to change it.
//
// Who a reset may be texted to, the send limits and the 5-try limit live in
// 20261217_staff_text_codes.sql, so parallel requests cannot get round them.
// Codes are never logged. Source must stay ASCII-only.
// ============================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'
import { sendEmail, renderBrandedEmail, emailConfigured, emailBrand, isValidEmail, escapeHtml } from '../_shared/email.ts'
import { sendTransactionalSms, smsConfigured } from '../_shared/sms.ts'

const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')
const SUPABASE_ANON_KEY    = Deno.env.get('SUPABASE_ANON_KEY')
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

const IP_WINDOW_MIN = 10
const IP_MAX        = 10
const BAD_CODE      = 'That code is wrong or has expired. Check it, or ask for a new one.'

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}

// deno-lint-ignore no-explicit-any
type Admin = any

// Uniform 6-digit code from the crypto RNG.
function newCode(): string {
  const buf = new Uint32Array(1)
  do { crypto.getRandomValues(buf) } while (buf[0] >= 4294000000)
  return String(buf[0] % 1000000).padStart(6, '0')
}

// Keyed hash: a 6-digit code under a plain hash could be guessed from the table.
async function hashCode(email: string, purpose: string, code: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey('raw', enc.encode(SUPABASE_SERVICE_KEY!), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(['staff-text-code', purpose, email, code].join('|')))
  return Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function smsModuleOn(admin: Admin): Promise<boolean> {
  try {
    // On unless switched off, the same default as the app (shared-config.js).
    const { data, error } = await admin.from('housing_settings').select('value').eq('key', 'module_enablement').limit(1)
    if (error) return false
    let v = data && data[0] ? data[0].value : null
    if (typeof v === 'string') { try { v = JSON.parse(v) } catch { v = null } }
    return !(v && v.sms_notifications === false)
  } catch (_e) { return false }
}

async function audit(admin: Admin, email: string, action: string, detail: string, actor: string): Promise<void> {
  try {
    await admin.from('housing_audit_log').insert({ entity_type: 'auth', entity_id: email, action, detail, actor })
  } catch (_e) { /* best-effort */ }
}

// Tell the account owner by email. The app's own mailbox sends it, so whoever
// holds the phone cannot stop it. Never blocks the action.
async function notice(email: string, subject: string, text: string): Promise<void> {
  if (!emailConfigured()) return
  try {
    const inner = '<p style="font-size:14px;line-height:1.65;color:#374151;margin:0 0 14px;">' + escapeHtml(text) + '</p>' +
      '<p style="font-size:14px;line-height:1.65;color:#374151;margin:0;"><strong>If this was not you</strong>, tell your housing administrator right away.</p>'
    await sendEmail({ to: email, to_name: '', subject, html: renderBrandedEmail(subject, inner) })
  } catch (e) { console.warn('[staff-text-code] notice failed: ' + (e as Error).message) }
}

// Run after the response is sent where the platform allows it.
async function afterResponse(work: Promise<void>): Promise<void> {
  // deno-lint-ignore no-explicit-any
  const rt = (globalThis as any).EdgeRuntime
  if (rt && typeof rt.waitUntil === 'function') { rt.waitUntil(work); return }
  await work
}

function last4(phone: string): string { return String(phone || '').slice(-4) }

async function requestReset(admin: Admin, email: string, ip: string): Promise<void> {
  try {
    if (ip) {
      try {
        const since = new Date(Date.now() - IP_WINDOW_MIN * 60000).toISOString()
        const { count } = await admin.from('magic_link_requests')
          .select('id', { count: 'exact', head: true }).eq('ip', ip).gte('created_at', since)
        if ((count || 0) >= IP_MAX) return
        await admin.from('magic_link_requests').insert({ email, ip })
      } catch (_e) { /* table missing: the per-person limits still apply */ }
    }
    const code = newCode()
    const { data, error } = await admin.rpc('staff_text_code_create', {
      p_email: email, p_purpose: 'password_reset', p_phone: null, p_hash: await hashCode(email, 'password_reset', code),
    })
    if (error) { console.warn('[staff-text-code] create failed: ' + error.message); return }
    const row = data && data[0]
    if (!row || row.status !== 'ok' || !row.phone) return
    const res = await sendTransactionalSms(admin, {
      to: row.phone,
      body: emailBrand() + ': your password reset code is ' + code + '. It expires in 10 minutes. Do not share it. If you did not ask for this, ignore it.',
      event: 'password_reset_code', entity_type: 'auth', entity_id: email, actor: 'self-service',
    })
    if (!res.ok || res.skipped) console.warn('[staff-text-code] reset text not sent: ' + (res.error || res.skipped))
  } catch (e) { console.warn('[staff-text-code] ' + (e as Error).message) }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_KEY) return json({ error: 'Server not configured' }, 500)
    const admin: Admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)
    const body = await req.json().catch(() => ({})) as Record<string, unknown>
    const action = String(body.action || '')

    // Nation-level setup only, so it says nothing about any account.
    let available = smsConfigured() && await smsModuleOn(admin)
    if (available && action === 'status') {
      const { error } = await admin.from('staff_text_codes').select('id').limit(1)
      if (error) available = false
    }
    if (action === 'status') return json({ ok: true, available })

    // ---- Signed out: password reset ----------------------------------------
    if (action === 'request' || action === 'verify') {
      if (!available) return json({ error: 'Text messages are not set up here. Use the emailed link.' }, 503)
      const email = String(body.email || '').toLowerCase().trim()
      if (!isValidEmail(email)) return json({ error: 'Enter a valid email address.' }, 400)

      if (action === 'request') {
        const ip = (req.headers.get('cf-connecting-ip') || req.headers.get('x-forwarded-for') || '').split(',')[0].trim()
        await afterResponse(requestReset(admin, email, ip))
        return json({ ok: true })
      }

      const code = String(body.code || '').replace(/\D/g, '')
      if (code.length !== 6) return json({ error: 'Enter all 6 digits.' }, 400)
      const { data: phone, error } = await admin.rpc('staff_text_code_use', {
        p_email: email, p_purpose: 'password_reset', p_hash: await hashCode(email, 'password_reset', code),
      })
      if (error) { console.warn('[staff-text-code] use failed: ' + error.message); return json({ error: 'Could not check the code. Try again.' }, 500) }
      if (!phone) return json({ error: BAD_CODE }, 400)

      const gen = await admin.auth.admin.generateLink({ type: 'recovery', email })
      const tokenHash = (gen && gen.data && gen.data.properties && gen.data.properties.hashed_token) || ''
      if (gen.error || !tokenHash) return json({ error: 'Could not start the reset. Use the emailed link.' }, 500)

      await audit(admin, email, 'password_reset_text_code', 'Password reset started with a code texted to the mobile ending ' + last4(phone), 'self-service')
      await afterResponse(notice(email, 'Password reset by text message',
        'Someone just used a code texted to your mobile ending ' + last4(phone) + ' to reset your ' + emailBrand() + ' password.'))
      return json({ ok: true, token_hash: tokenHash })
    }

    // ---- Signed in: the caller's own mobile --------------------------------
    if (['mobile_start', 'mobile_verify', 'mobile_alerts', 'mobile_remove'].indexOf(action) === -1) {
      return json({ error: 'Unknown action' }, 400)
    }
    const authHeader = req.headers.get('Authorization') || ''
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, { global: { headers: { Authorization: authHeader } } })
    const { data: { user }, error: authErr } = await userClient.auth.getUser()
    if (authErr || !user || !user.email) return json({ error: 'Please sign in again.' }, 401)
    const email = user.email.toLowerCase()
    const lit = email.replace(/[\\%_]/g, (c: string) => '\\' + c)
    const { data: rows } = await admin.from('staff').select('id, is_active, sms_number, sms_opt_in').ilike('email', lit).eq('is_active', true).limit(1)
    const me = rows && rows[0]
    if (!me) return json({ error: 'Only active staff can do this.' }, 403)

    // A session that skipped its second step may not change these.
    const hasFactor = ((user.factors || []) as { status?: string }[]).some((f) => f.status === 'verified')
    if (hasFactor) {
      let aal = ''
      try {
        const part = authHeader.replace(/^Bearer\s+/i, '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
        aal = JSON.parse(atob(part + '='.repeat((4 - part.length % 4) % 4))).aal || ''
      } catch (_e) { /* treated as not stepped up */ }
      if (aal !== 'aal2') return json({ error: 'Sign out, sign in again with your two-factor code, then try again.' }, 403)
    }

    const now = new Date().toISOString()
    const optIn = body.opt_in === true

    if (action === 'mobile_alerts') {
      if (optIn && !me.sms_number) return json({ error: 'Add a mobile number first.' }, 400)
      const patch: Record<string, unknown> = { sms_opt_in: optIn }
      if (optIn && me.sms_opt_in !== true) patch.sms_opt_in_at = now
      if (!optIn && me.sms_opt_in === true) patch.sms_opt_out_at = now
      const { error } = await admin.from('staff').update(patch).eq('id', me.id)
      if (error) return json({ error: 'Could not save. Try again.' }, 500)
      await audit(admin, email, 'staff_text_alerts', 'Turned own text alerts ' + (optIn ? 'on' : 'off'), email)
      return json({ ok: true })
    }

    if (action === 'mobile_remove') {
      const patch: Record<string, unknown> = { sms_number: null, sms_opt_in: false }
      if (me.sms_opt_in === true) patch.sms_opt_out_at = now
      const { error } = await admin.from('staff').update(patch).eq('id', me.id)
      if (error) return json({ error: 'Could not save. Try again.' }, 500)
      await audit(admin, email, 'staff_mobile_removed', 'Removed own mobile number', email)
      await afterResponse(notice(email, 'Mobile number removed', 'The mobile number on your ' + emailBrand() + ' staff account was just removed.'))
      return json({ ok: true })
    }

    if (action === 'mobile_start') {
      if (!available) return json({ error: 'Text messages are not set up here yet.' }, 503)
      const phone = String(body.phone || '').trim()
      // Canada / US numbers only, so this cannot be used to run up premium texts.
      if (!/^\+1[2-9]\d{2}[2-9]\d{6}$/.test(phone)) return json({ error: 'Enter a valid Canadian or US mobile number.' }, 400)
      const password = String(body.password || '')
      if (!password) return json({ error: 'Enter your current password.' }, 400)
      const pr = await fetch(SUPABASE_URL + '/auth/v1/token?grant_type=password', {
        method: 'POST', headers: { 'Content-Type': 'application/json', apikey: SUPABASE_ANON_KEY },
        body: JSON.stringify({ email, password }),
      })
      if (!pr.ok) return json({ error: pr.status === 429 ? 'Too many tries. Wait a minute and try again.' : 'Your current password is not correct.' }, pr.status === 429 ? 429 : 400)

      const code = newCode()
      const { data, error } = await admin.rpc('staff_text_code_create', {
        p_email: email, p_purpose: 'mobile', p_phone: phone, p_hash: await hashCode(email, 'mobile', code),
      })
      if (error) { console.warn('[staff-text-code] create failed: ' + error.message); return json({ error: 'Could not send a code. Your administrator may need to finish the setup.' }, 500) }
      const row = data && data[0]
      if (!row || row.status !== 'ok') return json({ error: 'Too many codes were sent. Wait a minute and try again; there is also an hourly limit.' }, 429)
      const res = await sendTransactionalSms(admin, {
        to: phone,
        body: emailBrand() + ': your code to confirm this mobile is ' + code + '. It expires in 10 minutes. Do not share it.',
        event: 'mobile_confirm_code', entity_type: 'auth', entity_id: email, actor: email,
      })
      if (res.skipped === 'optout') return json({ error: 'That number has opted out of our texts, so we cannot send a code to it. Use another number or ask your administrator.' }, 400)
      if (!res.ok) return json({ error: 'The text could not be sent. Check the number and try again.' }, 502)
      return json({ ok: true })
    }

    // mobile_verify
    const code = String(body.code || '').replace(/\D/g, '')
    if (code.length !== 6) return json({ error: 'Enter all 6 digits.' }, 400)
    const { data: phone, error } = await admin.rpc('staff_text_code_use', {
      p_email: email, p_purpose: 'mobile', p_hash: await hashCode(email, 'mobile', code),
    })
    if (error) { console.warn('[staff-text-code] use failed: ' + error.message); return json({ error: 'Could not check the code. Try again.' }, 500) }
    if (!phone) return json({ error: BAD_CODE }, 400)
    const patch: Record<string, unknown> = { sms_number: phone, sms_opt_in: optIn }
    if (optIn) patch.sms_opt_in_at = now
    else if (me.sms_opt_in === true) patch.sms_opt_out_at = now
    const { error: upErr } = await admin.from('staff').update(patch).eq('id', me.id)
    if (upErr) return json({ error: 'Could not save the number. Try again.' }, 500)
    await audit(admin, email, 'staff_mobile_confirmed', 'Confirmed own mobile ending ' + last4(phone) + (optIn ? ', text alerts on' : ', text alerts off'), email)
    await afterResponse(notice(email, 'Mobile number changed',
      'The mobile number on your ' + emailBrand() + ' staff account was just changed to one ending ' + last4(phone) + '. It can be used to reset your password.'))
    return json({ ok: true, phone })
  } catch (err) {
    console.warn('[staff-text-code] ' + (err as Error).message)
    return json({ error: 'Could not process the request.' }, 500)
  }
})
