// ============================================================================
// platform-finance-ocr - read a bill or a bank statement for the Bookkeeping tab.
//
// Two kinds (POST { kind, file: { name, contentType, dataBase64 }, accounts? }):
//   kind: 'invoice'  -> { vendor, invoice_date, subtotal, hst, total,
//                         suggested_code, description }
//                       accounts = [{code,name}] expense accounts to choose from.
//   kind: 'bank'     -> { period_start, period_end, opening_balance,
//                         ending_balance, transactions: [{date, description,
//                         amount}] }  (amount: + money in, - money out)
//
// The admin Bookkeeping tab uploads the file; Claude reads it and the client
// pre-fills a journal entry (invoice) or the reconciliation table (bank) for the
// user to confirm. Nothing is posted by this function.
//
// Auth: valid Supabase user JWT AND platform super-admin (control-plane
// super_admins table, service role). Non-admins refused. Deployed to the
// PLATFORM project, JWT verify ON. Only secret beyond the auto-injected ones is
// the platform ANTHROPIC_API_KEY. Source MUST stay ASCII-only.
//
// Deploy: deploy-platform-functions.yml (platform project).
// ============================================================================

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const ANTHROPIC_KEY        = Deno.env.get('ANTHROPIC_API_KEY')
const SUPABASE_URL         = Deno.env.get('SUPABASE_URL')
const SUPABASE_ANON_KEY    = Deno.env.get('SUPABASE_ANON_KEY')
const SUPABASE_SERVICE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')

const MODEL     = 'claude-sonnet-4-6'
const MAX_BYTES = 12 * 1024 * 1024
const MAX_TXNS  = 300

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}
function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })
}
function b64Bytes(b64: string): number {
  const len = b64.length; let pad = 0
  if (len >= 1 && b64[len - 1] === '=') pad++
  if (len >= 2 && b64[len - 2] === '=') pad++
  return Math.floor((len * 3) / 4) - pad
}
function nnum(v: unknown): number | null {
  if (typeof v === 'number' && isFinite(v)) return v
  if (typeof v === 'string' && v.trim()) { const n = parseFloat(v.replace(/[^0-9.\-]/g, '')); if (isFinite(n)) return n }
  return null
}

const INVOICE_TOOL = {
  name: 'record_invoice',
  description: 'Return the vendor, date, amounts and best-fit expense account for the uploaded bill.',
  input_schema: {
    type: 'object',
    properties: {
      vendor:         { type: 'string', description: 'The supplier / vendor the bill is from.' },
      invoice_date:   { type: 'string', description: 'The invoice date as YYYY-MM-DD, or empty if not shown.' },
      subtotal:       { type: ['number', 'null'], description: 'Pre-tax subtotal in dollars.' },
      hst:            { type: ['number', 'null'], description: 'GST/HST / sales tax in dollars, or null.' },
      total:          { type: ['number', 'null'], description: 'Grand total in dollars.' },
      suggested_code: { type: 'string', description: 'The best-fit expense account CODE from the provided list, or empty.' },
      description:    { type: 'string', description: 'One short line describing what was purchased.' },
    },
    required: ['vendor'],
  },
}
const BANK_TOOL = {
  name: 'record_bank_statement',
  description: 'Return the statement period, balances and every transaction line.',
  input_schema: {
    type: 'object',
    properties: {
      period_start:    { type: 'string', description: 'Statement period start, YYYY-MM-DD.' },
      period_end:      { type: 'string', description: 'Statement period end, YYYY-MM-DD.' },
      opening_balance: { type: ['number', 'null'], description: 'Opening balance in dollars.' },
      ending_balance:  { type: ['number', 'null'], description: 'Closing / ending balance in dollars.' },
      transactions: {
        type: 'array',
        description: 'One entry per transaction line on the statement.',
        items: {
          type: 'object',
          properties: {
            date:        { type: 'string', description: 'Transaction date, YYYY-MM-DD.' },
            description: { type: 'string', description: 'The transaction description as printed.' },
            amount:      { type: 'number', description: 'Signed dollars: positive for money IN (deposit/credit), negative for money OUT (withdrawal/debit).' },
          },
          required: ['amount'],
        },
      },
    },
    required: ['transactions'],
  },
}

serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)
  try {
    if (!ANTHROPIC_KEY) return json({ error: 'ANTHROPIC_API_KEY secret not set on the platform project' }, 500)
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
    const kind = String(body.kind || 'invoice')
    const file = body.file || {}
    const contentType = String(file.contentType || '').toLowerCase()
    const dataB64 = String(file.dataBase64 || '')
    if (!dataB64) return json({ error: 'Provide a file to read.' }, 400)
    if (b64Bytes(dataB64) > MAX_BYTES) return json({ error: 'File is too large (max ~12 MB).' }, 400)
    const isPdf = contentType.indexOf('pdf') >= 0
    const isImg = contentType.indexOf('image/') === 0
    if (!isPdf && !isImg) return json({ error: 'Unsupported file type. Upload a PDF or an image (JPG/PNG).' }, 400)
    const sourceBlock = isPdf
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: dataB64 } }
      : { type: 'image',    source: { type: 'base64', media_type: contentType || 'image/jpeg', data: dataB64 } }

    let tool, prompt
    if (kind === 'bank') {
      tool = BANK_TOOL
      prompt = 'This document is a bank account statement. Read the statement period, the opening and ' +
        'ending balances, and EVERY transaction line. For each transaction return the date (YYYY-MM-DD), ' +
        'the description as printed, and a SIGNED amount in dollars: positive for money coming IN ' +
        '(deposits, credits) and negative for money going OUT (withdrawals, debits, fees, cheques). Do not ' +
        'include the opening/closing balance rows as transactions. Return every line via the ' +
        'record_bank_statement tool.'
    } else {
      tool = INVOICE_TOOL
      const accts = Array.isArray(body.accounts) ? body.accounts : []
      const acctList = accts.map((a: Record<string, unknown>) => String(a.code) + ' ' + String(a.name)).join('; ') || 'none provided'
      prompt = 'This document is a bill / invoice / receipt for a business purchase. Extract the vendor, ' +
        'the invoice date (YYYY-MM-DD), the pre-tax subtotal, the GST/HST (sales tax), and the grand total, ' +
        'all in dollars. Also pick the single best-fit expense account CODE from this list (or leave empty ' +
        'if none fits): [' + acctList + ']. Give a one-line description of what was purchased. Return it ' +
        'via the record_invoice tool. Do not invent amounts that are not on the document.'
    }

    const payload = {
      model: MODEL, max_tokens: 4000,
      tools: [tool], tool_choice: { type: 'tool', name: tool.name },
      messages: [{ role: 'user', content: [sourceBlock as Record<string, unknown>, { type: 'text', text: prompt }] }],
    }
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': ANTHROPIC_KEY as string, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify(payload),
    })
    const data = await r.json()
    if (!r.ok) return json({ error: 'AI request failed', detail: JSON.stringify(data).slice(0, 400) }, 502)
    const content = (data.content as Array<Record<string, unknown>>) || []
    const toolUse = content.find((b) => b.type === 'tool_use')
    const out = (toolUse && (toolUse.input as Record<string, unknown>)) || {}

    if (kind === 'bank') {
      const raw = Array.isArray(out.transactions) ? out.transactions : []
      const transactions = raw.slice(0, MAX_TXNS).map((t: Record<string, unknown>) => ({
        date: String(t.date || '').slice(0, 10),
        description: String(t.description || '').slice(0, 200),
        amount: nnum(t.amount) || 0,
      })).filter((t) => t.amount !== 0)
      return json({
        period_start: String(out.period_start || '').slice(0, 10),
        period_end: String(out.period_end || '').slice(0, 10),
        opening_balance: nnum(out.opening_balance),
        ending_balance: nnum(out.ending_balance),
        transactions,
      })
    }
    return json({
      vendor: String(out.vendor || '').slice(0, 160),
      invoice_date: String(out.invoice_date || '').slice(0, 10),
      subtotal: nnum(out.subtotal),
      hst: nnum(out.hst),
      total: nnum(out.total),
      suggested_code: String(out.suggested_code || '').slice(0, 20),
      description: String(out.description || '').slice(0, 200),
    })
  } catch (err) {
    return json({ error: (err as Error).message }, 500)
  }
})
