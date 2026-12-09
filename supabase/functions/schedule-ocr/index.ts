// Schedule OCR - Supabase Edge Function (multi-nation; no nation identity here)
// Deploy: supabase functions deploy schedule-ocr
// Secret:  reuses ANTHROPIC_API_KEY (already set for ai-chat)
//
// Purpose: turn an uploaded inspection/assessment schedule (a scanned image OR
// the text extracted from a digital PDF/CSV) into clean, structured rows the
// Batch Maintenance Request importer can match to units. It is pure extraction
// and normalization -- it creates NOTHING, reads no database table, and has no
// tools. The heavy lifting the client cannot do reliably (reading a scan,
// cleaning OCR noise like "6 PIex" / "Wawa5kashoo" / "Echurn", splitting a
// multi-unit building row) is what the model is asked for.
//
// Security: requires a valid Supabase user JWT (the browser sends the signed-in
// user's access token, NOT the public anon key) and the caller must be active
// staff in the `staff` table -- same gate as ai-chat, so this paid Anthropic
// call cannot be driven by the anon key.
//
// Source must stay ASCII-only (the dashboard editor parser breaks on non-ASCII).

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ANTHROPIC_KEY        = Deno.env.get('ANTHROPIC_API_KEY')
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')
const SUPABASE_ANON_KEY    = Deno.env.get('SUPABASE_ANON_KEY')
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

const MODEL      = 'claude-sonnet-5-5'
const MAX_IMAGES = 12            // hard cap on page images per request
const MAX_B64    = 5 * 1024 * 1024 // ~5MB base64 per image (Anthropic caps image size)

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  })
}

const ALLOWED_MEDIA = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

// What we want back. Kept small and explicit so the model returns tight JSON.
const EXTRACT_INSTRUCTIONS = [
  'You are extracting rows from a First Nation housing inspection / assessment',
  'schedule so they can be matched to housing units. The document is a table.',
  'Each data row is one unit to be inspected.',
  '',
  'Return ONLY a JSON object, no prose, in exactly this shape:',
  '{"rows":[{"address":"","resident":"","date":"","assessor":"","day":"","group":""}]}',
  '',
  'Rules:',
  '- address: the civic address / unit label exactly as written, cleaned of OCR',
  '  noise (e.g. "6 PIex" -> "6 Plex", "Wawa5kashoo" -> "Wawaskashoo"). Keep unit',
  '  qualifiers such as "8 Mahikan - Unit 2 (of 5)", "36 A Nabakhabo", "4B Musko".',
  '- resident: the resident / tenant name, OCR-cleaned (e.g. "Echurn" -> "Echum",',
  '  "Bonnie AlIen" -> "Bonnie Allen", "BarryTaylor" -> "Barry Taylor"). If the',
  '  cell says the unit is empty (any spelling of "Vacant", "yacant"), use exactly',
  '  "Vacant". If there is no resident, use "".',
  '- date: the assessment date as YYYY-MM-DD if one is present, else "".',
  '- assessor: the assigned assessor / inspector text if present, else "".',
  '- day: the day of week if present, else "".',
  '- group: "primary" for the main scope, or "backup" for any contingency /',
  '  back-up / standby section. Default "primary".',
  '- Include EVERY data row, including vacant units and back-up units.',
  '- Do NOT invent rows. Do NOT include header, total, or footnote lines.',
  '- Do NOT include any address or resident that is not visibly in the document.',
].join('\n')

async function callClaude(content: unknown[]): Promise<Record<string, unknown>> {
  const payload = {
    model: MODEL,
    max_tokens: 8000,
    system: EXTRACT_INSTRUCTIONS,
    messages: [{ role: 'user', content }],
  }
  const r = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': ANTHROPIC_KEY!,
      'anthropic-version': '2023-06-01',
    },
    body: JSON.stringify(payload),
  })
  const data = await r.json()
  if (!r.ok) throw new Error(JSON.stringify(data).slice(0, 600))
  return data
}

function replyText(data: Record<string, unknown>): string {
  const blocks = (data?.content as Array<Record<string, unknown>>) || []
  return blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text as string)
    .join('\n')
    .trim()
}

// Pull the JSON object out of the reply, tolerant of a stray ```json fence or
// leading prose the model might add despite the instruction.
function parseRows(text: string): Array<Record<string, string>> {
  let t = (text || '').trim()
  const fence = t.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) t = fence[1].trim()
  const start = t.indexOf('{')
  const end = t.lastIndexOf('}')
  if (start >= 0 && end > start) t = t.slice(start, end + 1)
  let obj: Record<string, unknown>
  try { obj = JSON.parse(t) } catch { return [] }
  const rows = Array.isArray(obj.rows) ? obj.rows : []
  const out: Array<Record<string, string>> = []
  for (const r of rows) {
    if (!r || typeof r !== 'object') continue
    const row = r as Record<string, unknown>
    const s = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
    const address = s(row.address)
    const resident = s(row.resident)
    if (!address && !resident) continue
    out.push({
      address,
      resident,
      date: s(row.date),
      assessor: s(row.assessor),
      day: s(row.day),
      group: s(row.group) === 'backup' ? 'backup' : 'primary',
    })
  }
  return out
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })

  try {
    if (!ANTHROPIC_KEY) return json({ error: 'ANTHROPIC_API_KEY secret not set on this function' }, 500)
    if (!SUPABASE_URL || !SUPABASE_ANON_KEY) return json({ error: 'Supabase env not configured' }, 500)

    // --- Auth: require a valid Supabase user JWT (not the anon key) ---
    const authHeader = req.headers.get('Authorization') || ''
    if (!authHeader.startsWith('Bearer ')) return json({ error: 'Missing or malformed Authorization header' }, 401)
    const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
      global: { headers: { Authorization: authHeader } },
    })
    const { data: { user }, error: authErr } = await userClient.auth.getUser()
    if (authErr || !user) return json({ error: 'Unauthorized', detail: authErr?.message }, 401)

    // --- Resolve the verified, authoritative staff role (active staff only) ---
    const email = (user.email || '').toLowerCase()
    let role = ''
    const admin = SUPABASE_SERVICE_KEY ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY) : null
    if (admin) {
      const { data: rows } = await admin
        .from('staff')
        .select('role')
        .eq('email', email)
        .eq('is_active', true)
        .limit(1)
      if (rows && rows.length) role = String(rows[0].role || '')
    }
    if (!role) return json({ error: 'Schedule import is available to active housing staff only.' }, 403)

    const body = await req.json()
    const text = typeof body.text === 'string' ? body.text : ''
    const images = Array.isArray(body.images) ? body.images : []

    // Build the user content: the text path (digital PDF/CSV) OR the image path
    // (a scan). Prefer whichever the client sent; allow both.
    const content: unknown[] = []
    let imageCount = 0
    for (const im of images) {
      if (imageCount >= MAX_IMAGES) break
      if (!im || typeof im !== 'object') continue
      const mt = String((im as Record<string, unknown>).media_type || '')
      const dataB64 = String((im as Record<string, unknown>).data || '')
      if (ALLOWED_MEDIA.indexOf(mt) < 0) continue
      if (!dataB64 || dataB64.length > MAX_B64) continue
      content.push({ type: 'image', source: { type: 'base64', media_type: mt, data: dataB64 } })
      imageCount++
    }
    if (text) {
      content.push({
        type: 'text',
        text: 'Here is the extracted text of the schedule. Extract the rows:\n\n' + text.slice(0, 60000),
      })
    }
    if (!content.length) return json({ error: 'Provide either text or at least one page image.' }, 400)
    if (!text) content.push({ type: 'text', text: 'Extract the rows from the schedule image(s) above.' })

    const data = await callClaude(content)
    const reply = replyText(data)
    const rows = parseRows(reply)
    return json({ rows, count: rows.length })
  } catch (e) {
    return json({ error: 'Extraction failed', detail: String((e && (e as Error).message) || e).slice(0, 300) }, 500)
  }
})
