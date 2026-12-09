// Position names for AI prompts.
//
// A nation can rename positions in Settings -> Nation -> Position names
// (housing_settings keys role_labels = full titles, role_short = short
// names). The app's screens, documents and emails translate the built-in
// names on the client; this helper gives the AI assistants the same mapping
// so their answers use the nation's own titles. Returns '' when nothing is
// renamed. ASCII-only source (the dashboard editor chokes on anything else).

// deno-lint-ignore no-explicit-any
type Admin = any

const DEFAULTS: Record<string, [string, string]> = {
  ed:                  ['Executive Director', 'ED'],
  housing_manager:     ['Housing Manager', 'HM'],
  housing_employee_l2: ['Housing Employee L2', 'HE-L2'],
  housing_employee_l1: ['Housing Employee L1', 'HE-L1'],
  field_employee:      ['Field Employee', 'FE'],
  cfo:                 ['CFO', 'CFO'],
  finance_l1:          ['Finance Clerk L1', 'FC'],
  super_user:          ['Super User', 'SU'],
}

async function readSetting(admin: Admin, key: string): Promise<Record<string, string>> {
  try {
    const { data } = await admin.from('housing_settings').select('value').eq('key', key).limit(1)
    let v = data && data[0] ? data[0].value : null
    if (typeof v === 'string') { try { v = JSON.parse(v) } catch { v = null } }
    return (v && typeof v === 'object') ? v as Record<string, string> : {}
  } catch (_) {
    return {}
  }
}

export async function positionsPromptNote(admin: Admin): Promise<string> {
  const titles = await readSetting(admin, 'role_labels')
  const shorts = await readSetting(admin, 'role_short')
  const lines: string[] = []
  for (const k of Object.keys(DEFAULTS)) {
    const [defT, defS] = DEFAULTS[k]
    const t = String(titles[k] || '').trim().slice(0, 60)
    const s = String(shorts[k] || '').trim().slice(0, 12)
    if ((t && t !== defT) || (s && s !== defS)) {
      lines.push('- ' + defT + ' (' + defS + ') is called "' + (t || defT) + '" (short: "' + (s || defS) + '")')
    }
  }
  if (!lines.length) return ''
  return '\n\n## Position names used by this nation\n'
    + 'This nation has renamed some staff positions. When you talk about these positions, always use the '
    + 'nation\'s names below instead of the built-in ones (the built-in names may still appear in data, '
    + 'role keys and these instructions):\n' + lines.join('\n')
}
