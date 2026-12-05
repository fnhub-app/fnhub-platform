// ========================================================================
// contractor-upload - Contractor Portal: contractor-submitted photos/invoices
// ------------------------------------------------------------------------
// POST (Authorization: Bearer <contractor phone-auth JWT>)
//   body: { unitId, projectNumber, kind: "photo"|"invoice",
//           filename, contentType, dataBase64 }
//
// Lets a contractor upload ONE file against a work order, but only after
// verifying server-side that the caller is a linked, active contractor AND
// owns that work order (contractor_work_orders). The file is written with the
// service role to a contractor-scoped storage path, and a file_uploaded audit
// row is recorded against the unit (entity "tenant") so it surfaces on the
// unit's Documents for staff. The client is never trusted; size + MIME are
// enforced here (size checked BEFORE decode, mirroring _shared/mr.ts).
//
// Secrets: auto-injected SUPABASE_URL, SUPABASE_ANON_KEY,
// SUPABASE_SERVICE_ROLE_KEY. Optional STORAGE_BUCKET (default housing-files).
// Deploys with JWT verification ON (default path in
// deploy-supabase-functions.yml). ASCII-only source.
// ========================================================================

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { sendTransactionalSms, isE164 } from "../_shared/sms.ts";

const SUPABASE_URL         = Deno.env.get("SUPABASE_URL");
const SUPABASE_ANON_KEY    = Deno.env.get("SUPABASE_ANON_KEY");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
const STORAGE_BUCKET       = Deno.env.get("STORAGE_BUCKET") || "housing-files";
const MAX_B64_LEN          = 14000000;              // ~10 MB raw
const MAX_NOTE_LEN         = 4000;
const ALLOWED_KINDS        = ["photo", "invoice", "note", "progress", "wsib", "insurance", "add_person", "completion", "accept", "set_invoice_access", "owner_add_person", "owner_remove_person"];
// Compliance proofs file to the CONTRACTOR record (not a unit), under the same
// contractors/<id>/<bucket>/ path the Contractor card reads back.
const COMPLIANCE_KINDS     = ["wsib", "insurance"];

const corsHeaders = {
  "Access-Control-Allow-Origin":  "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

// Keep only filename-safe chars; cap length. Never trust the client's name.
function safeName(s: unknown): string {
  const n = String(s == null ? "" : s).replace(/[^A-Za-z0-9._-]+/g, "_").slice(0, 120);
  return n || "file";
}

// Identity keys for matching a teammate (set_invoice_access): phone last-10
// (national number) or lowercased email. Mirrors contractor-claim's helpers.
function phoneKey(v: unknown): string {
  const d = String(v ?? "").replace(/[^\d]/g, "");
  return d.length > 10 ? d.slice(-10) : d;
}
function emailKey(v: unknown): string {
  return String(v ?? "").trim().toLowerCase();
}
// Normalize a North American number to E.164 for storage (people[]/invite).
// Best-effort: 10 digits -> +1XXXXXXXXXX; 11 starting with 1 -> +1...; else
// returns "" (caller treats a blank phone as "no phone").
function toE164(v: unknown): string {
  const d = String(v ?? "").replace(/[^\d]/g, "");
  if (d.length === 10) return "+1" + d;
  if (d.length === 11 && d[0] === "1") return "+" + d;
  if (d.length > 11) return "+" + d;
  return "";
}
// Owner-facing crew list the portal renders (keyed for toggle/remove).
// deno-lint-ignore no-explicit-any
function buildTeam(people: Array<Record<string, unknown>>): Array<Record<string, any>> {
  return people
    .filter((p) => p && (phoneKey(p.phone) || emailKey(p.email)))
    .map((p) => ({
      name:           String(p.name || ""),
      key:            phoneKey(p.phone) || emailKey(p.email),
      isOwner:        p.isOwner === true,
      canSeeInvoices: p.isOwner === true || p.canSeeInvoices === true,
    }));
}

function isAllowedType(ct: string): boolean {
  return /^image\//.test(ct) || ct === "application/pdf";
}

// Mirror of _cwoStatusForSow (shared-data.js): map a SOW's lifecycle + progress
// to the portal projection status. Keep in sync with the client helper. A
// contractor-reported 100% is "awaiting_signoff" (NOT closed) -- completion stays
// a staff decision, so dragging the slider to 100 can't self-close the job.
function cwoStatusFor(sow: Record<string, unknown>, percent: number): string {
  if (sow && sow.cancelled) return "closed";
  if (sow && sow.approval_status === "completed") return "closed";
  if (percent >= 100) return "awaiting_signoff";
  if (percent > 0) return "in_process";
  return "active";
}

// ---- Staff SMS alert on a contractor submission that needs review/approval --
// Texts staff when a contractor uploads something that needs staff action: an
// invoice (payment approval), a WSIB / insurance certificate (compliance review),
// or a request to add a team member (access approval). Photos / notes / progress
// are informational and do NOT text (they are flagged on the worklist).
// Role-gated: recipients are the roles configured in Settings -> Notifications
// (event contractor_submission), DEFAULT Housing Manager. Also gated by the
// sms_notifications module being on and the event's Text channel (default on).
// The deep link is resolved from a TRUSTED server source only (never the
// contractor's client, which could inject a phishing link). Best-effort: never
// throws into the submission path, and is awaited so the sends complete before
// the function instance is reclaimed.
const REVIEW_KIND_DOC: Record<string, string> = {
  invoice:    "an invoice",
  wsib:       "a WSIB clearance certificate",
  insurance:  "an insurance certificate",
  add_person: "a request to add a team member",
  completion: "a request to sign off the completed job",
};

function normRole(r: string): string {
  const v = (r || "").toLowerCase().trim();
  if (v === "hm" || v === "manager") return "housing_manager";
  if (v === "employee" || v === "staff") return "housing_employee_l1";
  if (v === "executive_director" || v === "executivedirector") return "ed";
  return v;
}

// deno-lint-ignore no-explicit-any
async function settingValue(admin: any, key: string): Promise<any> {
  try {
    const { data } = await admin.from("housing_settings").select("value").eq("key", key).limit(1);
    if (data && data.length) {
      let v = data[0].value;
      if (typeof v === "string") { try { v = JSON.parse(v); } catch (_e) { /* leave as string */ } }
      return v;
    }
  } catch (_e) { /* ignore */ }
  return null;
}

// Trusted staff-app base URL for the deep link. NEVER derived from contractor
// input. Priority: housing_settings.app_base_url -> APP_BASE_URL secret ->
// derive from housing_settings.intake_email (<sub>@fnhub.app). '' if unknown.
// deno-lint-ignore no-explicit-any
async function resolveAppBaseUrl(admin: any): Promise<string> {
  const direct = await settingValue(admin, "app_base_url");
  const ds = (typeof direct === "string") ? direct : (direct && direct.url);
  if (ds && /^https:\/\/[a-z0-9.-]+$/i.test(String(ds).trim())) return String(ds).trim().replace(/\/+$/, "");
  const envUrl = (Deno.env.get("APP_BASE_URL") || "").trim();
  if (/^https:\/\/[a-z0-9.-]+$/i.test(envUrl)) return envUrl.replace(/\/+$/, "");
  const intake = await settingValue(admin, "intake_email");
  const ie = (typeof intake === "string") ? intake : (intake && (intake.address || intake.email));
  const m = String(ie || "").trim().match(/^([a-z0-9-]+)@fnhub\.app$/i);
  if (m) return "https://" + m[1].toLowerCase() + ".fnhub.app";
  return "";
}

// deno-lint-ignore no-explicit-any
async function notifyStaffOfSubmission(admin: any, info: {
  kind: string; contractorId: string; address: string; amount: number | null;
}): Promise<void> {
  try {
    const docType = REVIEW_KIND_DOC[info.kind];
    if (!docType) return;   // only review/approval kinds notify

    // Gate 1: the SMS module must be enabled for this nation.
    const modules = await settingValue(admin, "module_enablement");
    if (!modules || modules.sms_notifications !== true) return;

    // Gate 2: the event's Text channel (default ON when unset).
    const templates = await settingValue(admin, "email_templates");
    const evt = (templates && templates.contractor_submission) || {};
    if (evt.channels && typeof evt.channels === "object" && evt.channels.sms === false) return;

    // Recipients: configured roles (default Housing Manager), active + opted-in.
    const roles = (Array.isArray(evt.recipientRoles) && evt.recipientRoles.length)
      ? evt.recipientRoles.map((r: unknown) => normRole(String(r)))
      : ["housing_manager"];
    const { data: staffRows } = await admin
      .from("staff").select("name, role, sms_number, sms_opt_in")
      .eq("is_active", true).eq("sms_opt_in", true);
    // deno-lint-ignore no-explicit-any
    const recipients = (staffRows || []).filter((s: any) =>
      roles.indexOf(normRole(String(s.role || ""))) !== -1 && isE164(s.sms_number));
    if (!recipients.length) return;

    // Contractor name (for the message) and the trusted app link.
    let contractorName = "A contractor";
    try {
      const { data: cRows } = await admin.from("housing_contractors").select("name").eq("id", info.contractorId).limit(1);
      if (cRows && cRows.length && cRows[0].name) contractorName = String(cRows[0].name);
    } catch (_e) { /* keep generic */ }
    const base = await resolveAppBaseUrl(admin);
    const link = base ? (base + "/housing.html") : "";
    const brand = (Deno.env.get("EMAIL_BRAND") || "").trim();

    const amtTxt = (info.kind === "invoice" && info.amount && info.amount > 0)
      ? " for $" + Number(info.amount).toFixed(2) : "";
    const where = info.address ? (" at " + info.address) : "";
    const body = (brand ? brand + ": " : "")
      + contractorName + " submitted " + docType + amtTxt + where
      + ". Review/approve in the housing app" + (link ? ": " + link : "")
      + ". Reply STOP to opt out.";

    for (const r of recipients) {
      await sendTransactionalSms(admin, {
        to: String(r.sms_number).trim(),
        body,
        event: "contractor_submission",
        entity_type: "contractor",
        entity_id: info.contractorId,
        actor: "contractor_portal",
      });
    }
  } catch (_e) { /* best-effort: never disturb the submission */ }
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST")    return jsonResponse({ error: "Method not allowed" }, 405);

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_KEY) {
    return jsonResponse({ error: "Server not configured" }, 500);
  }

  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Missing Authorization header" }, 401);
  }
  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authErr } = await userClient.auth.getUser();
  if (authErr || !user) return jsonResponse({ error: "Unauthorized", detail: authErr?.message }, 401);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch (_e) { body = {}; }
  const unitId        = String(body.unitId ?? "").trim();
  const projectNumber = String(body.projectNumber ?? "").trim();
  const kind          = String(body.kind ?? "").trim();
  const filename      = safeName(body.filename);
  const contentType   = String(body.contentType ?? "").trim().toLowerCase();
  let   dataBase64     = String(body.dataBase64 ?? "");
  // Non-negative only: the old regex kept '-', so a contractor could submit a
  // negative invoice that would offset the payment total if approved.
  const amount        = Math.max(0, Number(String(body.amount ?? "").replace(/[^0-9.]/g, "")) || 0);
  const noteText      = String(body.text ?? "").trim();
  const percent       = Math.max(0, Math.min(100, Math.round(Number(body.percent))));
  // "add_person" fields: a contractor asking staff to grant a colleague access.
  const personName    = String(body.personName ?? "").trim().slice(0, 120);
  const personPhone   = String(body.personPhone ?? "").trim().slice(0, 40);
  const personRole    = String(body.personRole ?? "").trim().slice(0, 80);
  const personEmail   = String(body.personEmail ?? "").trim().slice(0, 160);
  // "set_invoice_access" fields: the account owner toggling a teammate's
  // invoice visibility in the portal. targetKey = the teammate's phone last-10
  // or email; allow = grant/revoke.
  const targetKey     = String(body.targetKey ?? "").trim().slice(0, 160);
  const allowAccess   = body.allow === true || String(body.allow ?? "") === "true";

  // WSIB / insurance are account-level compliance proofs: they file to the
  // contractor record and (as of the global-compliance change) are uploaded from
  // the portal's account-level card with NO work order, so they are exempt from
  // the unitId/projectNumber requirement like add_person. (A compliance upload
  // that DOES carry a work order still works through the main path below.)
  const isCompliance = COMPLIANCE_KINDS.indexOf(kind) !== -1;

  // add_person, set_invoice_access and the owner crew-management kinds are
  // account-level (no work order), so they do not require unitId/projectNumber.
  const ACCOUNT_LEVEL_KINDS = ["add_person", "set_invoice_access", "owner_add_person", "owner_remove_person"];
  const isAccountLevel = ACCOUNT_LEVEL_KINDS.indexOf(kind) !== -1;
  if (!isAccountLevel && !isCompliance && (!unitId || !projectNumber)) return jsonResponse({ error: "Missing unitId / projectNumber" }, 400);
  if (ALLOWED_KINDS.indexOf(kind) === -1) return jsonResponse({ error: "Invalid kind" }, 400);
  if (kind === "invoice" && !(amount > 0)) return jsonResponse({ error: "Invoice amount must be greater than zero" }, 400);
  if (kind === "note") {
    if (!noteText) return jsonResponse({ error: "Empty note" }, 400);
    if (noteText.length > MAX_NOTE_LEN) return jsonResponse({ error: "Note too long" }, 413);
  } else if (kind === "progress") {
    if (!Number.isFinite(Number(body.percent))) return jsonResponse({ error: "Invalid percent" }, 400);
  } else if (kind === "add_person") {
    // A teammate can be invited by mobile OR email (either supports portal
    // sign-in), so require the name plus at least one reachable identity.
    if (!personName || (!personPhone && !personEmail)) return jsonResponse({ error: "A name and a mobile number or email are required" }, 400);
    if (personPhone && personPhone.replace(/[^0-9]/g, "").length < 10) return jsonResponse({ error: "Enter a valid mobile number" }, 400);
    if (personEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(personEmail)) return jsonResponse({ error: "Enter a valid email address" }, 400);
  } else if (kind === "set_invoice_access") {
    // Owner-only toggle; owner verified against the contractor record below.
    if (!targetKey) return jsonResponse({ error: "Missing target teammate" }, 400);
  } else if (kind === "owner_add_person") {
    // Owner adds a crew member directly (name + mobile and/or email).
    if (!personName || (!personPhone && !personEmail)) return jsonResponse({ error: "A name and a mobile number or email are required" }, 400);
    if (personPhone && personPhone.replace(/[^0-9]/g, "").length < 10) return jsonResponse({ error: "Enter a valid mobile number" }, 400);
    if (personEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(personEmail)) return jsonResponse({ error: "Enter a valid email address" }, 400);
  } else if (kind === "owner_remove_person") {
    if (!targetKey) return jsonResponse({ error: "Missing target teammate" }, 400);
  } else if (kind === "completion") {
    // No file, no extra fields -- the contractor signalling the job is done.
    // (Handled below; it must NOT fall into the file-validation branch, which
    // would wrongly reject it for having no image/PDF.)
  } else if (kind === "accept") {
    // No file -- the contractor accepting the work order and agreeing to terms.
    // Handled below; must not fall into the file-validation branch.
  } else {
    if (!isAllowedType(contentType)) return jsonResponse({ error: "Only images and PDFs are allowed" }, 415);
    // Strip a data: URI prefix if the client left one on.
    const comma = dataBase64.indexOf(",");
    if (dataBase64.slice(0, 5) === "data:" && comma !== -1) dataBase64 = dataBase64.slice(comma + 1);
    if (!dataBase64) return jsonResponse({ error: "Empty file" }, 400);
    if (dataBase64.length > MAX_B64_LEN) return jsonResponse({ error: "File too large (max ~10 MB)" }, 413);
  }

  const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);

  // 1) Resolve the caller's contractor id (linked + active).
  const { data: cuRows } = await admin
    .from("contractor_users")
    .select("contractor_id, is_active")
    .eq("auth_user_id", user.id)
    .limit(1);
  const cu = cuRows && (cuRows[0] as Record<string, unknown> | undefined);
  if (!cu || cu.is_active === false) return jsonResponse({ error: "Not a linked contractor" }, 403);
  const contractorId = String(cu.contractor_id);

  // add_person: account-level (no work order). Record a pending request for staff
  // to approve on the landing-page worklist. Staff approval adds the person to the
  // contractor's people[] AND creates the portal invite; nothing here grants
  // access on its own. Handled BEFORE the work-order ownership check below.
  if (kind === "add_person") {
    const nowIso = new Date().toISOString();
    const { error } = await admin.from("contractor_people_requests").insert({
      contractor_id: contractorId,
      requested_by:  user.phone || contractorId,
      name:          personName,
      phone:         personPhone,
      role:          personRole || null,
      email:         personEmail || null,
      status:        "pending",
      created_at:    nowIso,
    });
    if (error) return jsonResponse({ error: "Could not submit the request. Please try again." }, 500);
    try {
      await admin.from("housing_audit_log").insert({
        entity_type: "contractor", entity_id: contractorId, action: "contractor_person_requested",
        detail: JSON.stringify({
          name: personName, phone: personPhone, role: personRole,
          source: "contractor_portal", actor_name: user.phone || contractorId,
        }),
        actor: user.phone || user.id, created_at: nowIso,
      });
    } catch (_e) { /* non-fatal: the request row above is the authoritative record */ }
    await notifyStaffOfSubmission(admin, { kind: "add_person", contractorId, address: "", amount: null });
    return jsonResponse({ ok: true, kind: "add_person" });
  }

  // set_invoice_access: the account OWNER grants/revokes a teammate's invoice
  // visibility in the portal. Owner is set by staff on the Contractor card
  // (people[].isOwner); the grant is people[].canSeeInvoices. Both ride the
  // housing_contractors `data` jsonb (no migration). Caller must be the owner.
  if (kind === "set_invoice_access") {
    const nowIso = new Date().toISOString();
    const { data: ctRows } = await admin
      .from("housing_contractors").select("id, data").eq("id", contractorId).limit(1);
    const ct = ctRows && (ctRows[0] as Record<string, unknown> | undefined);
    if (!ct) return jsonResponse({ error: "Contractor not found" }, 404);
    const ctData = (ct.data && typeof ct.data === "object") ? ct.data as Record<string, unknown> : {};
    const people = Array.isArray(ctData.people) ? ctData.people as Array<Record<string, unknown>> : [];
    const cpKey = phoneKey(user.phone);
    const ceKey = emailKey(user.email);
    const meEntry = people.find((p) => p && ((cpKey && phoneKey(p.phone) === cpKey) || (ceKey && emailKey(p.email) === ceKey)));
    if (!meEntry || meEntry.isOwner !== true) {
      return jsonResponse({ error: "Only the account owner can change invoice access" }, 403);
    }
    const target = people.find((p) => p && (phoneKey(p.phone) === targetKey || emailKey(p.email) === targetKey));
    if (!target) return jsonResponse({ error: "Teammate not found" }, 404);
    if (target.isOwner === true) return jsonResponse({ error: "The owner always has invoice access" }, 400);
    target.canSeeInvoices = allowAccess;
    const { error: upErr } = await admin.from("housing_contractors").update({ data: ctData }).eq("id", contractorId);
    if (upErr) return jsonResponse({ error: "Could not update invoice access" }, 500);
    try {
      await admin.from("housing_audit_log").insert({
        entity_type: "contractor", entity_id: contractorId, action: "contractor_invoice_access_changed",
        detail: JSON.stringify({
          target: String(target.name || targetKey), allow: allowAccess,
          source: "contractor_portal", actor_name: user.phone || user.email || contractorId,
        }),
        actor: user.phone || user.email || user.id, created_at: nowIso,
      });
    } catch (_e) { /* non-fatal: the data write above is authoritative */ }
    return jsonResponse({ ok: true, kind: "set_invoice_access", team: buildTeam(people) });
  }

  // owner_add_person / owner_remove_person: the account OWNER self-manages crew
  // portal access (no staff approval). Owner is set by staff on the Contractor
  // card (people[].isOwner) and auto-assigned to the first key contact when the
  // business is created. Both re-verify the caller is the owner server-side.
  if (kind === "owner_add_person" || kind === "owner_remove_person") {
    const nowIso = new Date().toISOString();
    const { data: ctRows } = await admin
      .from("housing_contractors").select("id, data").eq("id", contractorId).limit(1);
    const ct = ctRows && (ctRows[0] as Record<string, unknown> | undefined);
    if (!ct) return jsonResponse({ error: "Contractor not found" }, 404);
    const ctData = (ct.data && typeof ct.data === "object") ? ct.data as Record<string, unknown> : {};
    let people = Array.isArray(ctData.people) ? ctData.people as Array<Record<string, unknown>> : [];
    const cpKey = phoneKey(user.phone);
    const ceKey = emailKey(user.email);
    const meEntry = people.find((p) => p && ((cpKey && phoneKey(p.phone) === cpKey) || (ceKey && emailKey(p.email) === ceKey)));
    if (!meEntry || meEntry.isOwner !== true) {
      return jsonResponse({ error: "Only the account owner can manage crew access" }, 403);
    }

    if (kind === "owner_add_person") {
      const e164 = toE164(personPhone);
      const em   = emailKey(personEmail);
      const dup  = people.some((p) =>
        (e164 && phoneKey(p.phone) === phoneKey(e164)) || (em && emailKey(p.email) === em));
      if (!dup) {
        people.push({ name: personName, phone: e164 || personPhone || "", email: em || "", role: "contact" });
        ctData.people = people;
        const { error: upErr } = await admin.from("housing_contractors").update({ data: ctData }).eq("id", contractorId);
        if (upErr) return jsonResponse({ error: "Could not add the crew member" }, 500);
      }
      // Authorize sign-in: a 30-day invite carrying whichever channel(s) we have.
      const expires = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
      await admin.from("contractor_invites").insert({
        phone: e164 || null, email: em || null, contractor_id: contractorId,
        role: "contact", invited_by: user.phone || user.email || contractorId, expires_at: expires,
      });
      try {
        await admin.from("housing_audit_log").insert({
          entity_type: "contractor", entity_id: contractorId, action: "contractor_person_added_by_owner",
          detail: JSON.stringify({ name: personName, phone: e164 || "", email: em || "", source: "contractor_portal", actor_name: user.phone || user.email || contractorId }),
          actor: user.phone || user.email || user.id, created_at: nowIso,
        });
      } catch (_e) { /* non-fatal */ }
      return jsonResponse({ ok: true, kind: "owner_add_person", team: buildTeam(people) });
    }

    // owner_remove_person
    const target = people.find((p) => p && (phoneKey(p.phone) === targetKey || emailKey(p.email) === targetKey));
    if (!target) return jsonResponse({ error: "Crew member not found" }, 404);
    if (target.isOwner === true) return jsonResponse({ error: "The owner cannot be removed here" }, 400);
    const tPhone = phoneKey(target.phone);
    const tEmail = emailKey(target.email);
    // 1) Drop from the contractor record.
    people = people.filter((p) => p !== target);
    ctData.people = people;
    const { error: upErr2 } = await admin.from("housing_contractors").update({ data: ctData }).eq("id", contractorId);
    if (upErr2) return jsonResponse({ error: "Could not remove the crew member" }, 500);
    // 2) Deactivate any linked logins (match by phone last-10 or email).
    try {
      const { data: cuAll } = await admin
        .from("contractor_users").select("auth_user_id, phone, email").eq("contractor_id", contractorId);
      for (const u of (cuAll || []) as Array<Record<string, unknown>>) {
        if ((tPhone && phoneKey(u.phone) === tPhone) || (tEmail && emailKey(u.email) === tEmail)) {
          await admin.from("contractor_users").update({ is_active: false }).eq("auth_user_id", u.auth_user_id);
        }
      }
    } catch (_e) { /* non-fatal: record already updated */ }
    // 3) Consume any unused invite so a removed member can't re-claim.
    try {
      const { data: invAll } = await admin
        .from("contractor_invites").select("id, phone, email").eq("contractor_id", contractorId).is("used_at", null);
      for (const iv of (invAll || []) as Array<Record<string, unknown>>) {
        if ((tPhone && phoneKey(iv.phone) === tPhone) || (tEmail && emailKey(iv.email) === tEmail)) {
          await admin.from("contractor_invites").update({ used_at: nowIso }).eq("id", iv.id);
        }
      }
    } catch (_e) { /* non-fatal */ }
    try {
      await admin.from("housing_audit_log").insert({
        entity_type: "contractor", entity_id: contractorId, action: "contractor_person_removed_by_owner",
        detail: JSON.stringify({ name: String(target.name || targetKey), source: "contractor_portal", actor_name: user.phone || user.email || contractorId }),
        actor: user.phone || user.email || user.id, created_at: nowIso,
      });
    } catch (_e) { /* non-fatal */ }
    return jsonResponse({ ok: true, kind: "owner_remove_person", team: buildTeam(people) });
  }

  // Account-level WSIB / insurance proof (no work order). Files to the
  // contractor record (contractors/<id>/<kind>/) exactly as the per-unit path
  // did, writes the file_uploaded meta against the CONTRACTOR entity (so it
  // surfaces on the Contractor card), flags staff on the worklist, and texts
  // them -- but is NOT tied to any job. The file was already type/size-validated
  // above (compliance is a file kind). Handled BEFORE the work-order ownership
  // check, which does not apply when there is no work order.
  if (isCompliance && !unitId) {
    let cbytes: Uint8Array;
    try {
      const bin = atob(dataBase64);
      cbytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) cbytes[i] = bin.charCodeAt(i);
    } catch (_e) {
      return jsonResponse({ error: "Could not decode file" }, 400);
    }
    const cpath = "contractors/" + contractorId + "/" + kind + "/" + Date.now() + "_" + filename;
    const cEncoded = cpath.split("/").map(encodeURIComponent).join("/");
    const cup = await fetch(SUPABASE_URL + "/storage/v1/object/" + STORAGE_BUCKET + "/" + cEncoded, {
      method: "POST",
      headers: {
        "Authorization": "Bearer " + SUPABASE_SERVICE_KEY,
        "apikey": SUPABASE_SERVICE_KEY,
        "Content-Type": contentType,
        "x-upsert": "true",
      },
      body: cbytes,
    });
    if (!cup.ok) {
      const t = await cup.text().catch(() => "");
      return jsonResponse({ error: "Upload failed", detail: t.slice(0, 200) }, 502);
    }
    const cName  = (kind === "wsib" ? "[Contractor WSIB] " : "[Contractor insurance] ") + filename;
    const cActor = user.phone || user.email || contractorId;
    const cNow   = new Date().toISOString();
    // Resolve the contractor's business name so the staff worklist row is
    // legible (account-level uploads have no property address to show).
    let cCtName = "";
    try {
      const { data: cctRows } = await admin.from("housing_contractors").select("name").eq("id", contractorId).limit(1);
      if (cctRows && cctRows[0]) cCtName = String((cctRows[0] as Record<string, unknown>).name || "");
    } catch (_e) { /* non-fatal */ }
    try {
      await admin.from("housing_audit_log").insert({
        entity_type: "contractor",
        entity_id:   contractorId,
        action:      "file_uploaded",
        detail:      JSON.stringify({
          path: cpath, name: cName, size: cbytes.length, type: contentType,
          source: "contractor_portal", kind: kind, actor_name: cActor,
        }),
        actor:       user.phone || user.email || user.id,
        created_at:  cNow,
      });
    } catch (_e) { /* non-fatal: the file is stored regardless */ }
    // Flag it on the staff worklist. Account-level: the NOT NULL unit columns
    // take an empty string (no job is associated).
    try {
      await admin.from("contractor_submissions").insert({
        contractor_id: contractorId, unit_id: "", sow_project_number: "", address: cCtName,
        kind: kind, status: "new", file_path: cpath, file_name: filename,
        file_type: contentType, created_by: cActor, created_at: cNow,
      });
    } catch (_e) { /* non-fatal: the file + audit row above are authoritative */ }
    await notifyStaffOfSubmission(admin, { kind, contractorId, address: cCtName, amount: null });
    return jsonResponse({ ok: true, name: cName });
  }

  // 2) Confirm the work order is THEIRS.
  const { data: woRows } = await admin
    .from("contractor_work_orders")
    .select("id, contractor_id, address, data")
    .eq("sow_unit_id", unitId)
    .eq("sow_project_number", projectNumber)
    .limit(1);
  const wo = woRows && (woRows[0] as Record<string, unknown> | undefined);
  if (!wo || String(wo.contractor_id) !== contractorId) {
    return jsonResponse({ error: "Not your work order" }, 403);
  }

  // Invoice-visibility WRITE gate (audit M-C1): a teammate the owner has NOT
  // granted invoice access must not submit invoices either (the RLS SELECT
  // policy is the matching read-gate). Fail-open until an owner is designated,
  // matching contractor-claim's canSeeInvoices. Only invoice kind is gated.
  if (kind === "invoice") {
    const { data: ctInvRows } = await admin
      .from("housing_contractors").select("data").eq("id", contractorId).limit(1);
    const ctInv = ctInvRows && (ctInvRows[0] as Record<string, unknown> | undefined);
    const ctInvData = (ctInv && ctInv.data && typeof ctInv.data === "object") ? ctInv.data as Record<string, unknown> : {};
    const invPeople = Array.isArray(ctInvData.people) ? ctInvData.people as Array<Record<string, unknown>> : [];
    const ownerSetInv = invPeople.some((p) => p && p.isOwner === true);
    if (ownerSetInv) {
      const ipk = phoneKey(user.phone), iek = emailKey(user.email);
      const meInv = invPeople.find((p) => p && ((ipk && phoneKey(p.phone) === ipk) || (iek && emailKey(p.email) === iek)));
      const canSeeInv = !!(meInv && (meInv.isOwner === true || meInv.canSeeInvoices === true));
      if (!canSeeInv) return jsonResponse({ error: "You do not have invoice access for this contractor" }, 403);
    }
  }

  const woAddress = (wo.address == null) ? "" : String(wo.address);
  const createdBy = user.phone || contractorId;

  // Insert a staff review-queue row (service role). Every submission surfaces on
  // the landing-page worklist: invoices as 'pending' (need approval), photos and
  // notes as 'new' (flagged to read). Returns true on success. For a photo/note
  // the file/audit row written alongside is authoritative, so a failure here is
  // non-fatal; for an INVOICE this row IS the approval workflow (nothing enters
  // the payment schedule without it), so the caller treats a failure as fatal.
  async function recordSubmission(fields: Record<string, unknown>): Promise<boolean> {
    try {
      const { error } = await admin.from("contractor_submissions").insert(Object.assign({
        contractor_id:      contractorId,
        unit_id:            unitId,
        sow_project_number: projectNumber,
        address:            woAddress,
        created_by:         createdBy,
        created_at:         new Date().toISOString(),
      }, fields));
      return !error;
    } catch (_e) { return false; }
  }

  // Note: no file. Record an append-only contractor_note audit row against the
  // unit (authoritative; shows in the master Audit Log), and best-effort append
  // it to the SOW's data.contractorNotes[] so it rides the work order too.
  if (kind === "note") {
    const nowIso = new Date().toISOString();
    try {
      await admin.from("housing_audit_log").insert({
        entity_type: "tenant",
        entity_id:   unitId,
        action:      "contractor_note",
        detail:      JSON.stringify({
          text: noteText, project_number: projectNumber, source: "contractor_portal",
          actor_name: user.phone || contractorId,
        }),
        actor:       user.phone || user.id,
        created_at:  nowIso,
      });
    } catch (_e) {
      return jsonResponse({ error: "Could not save the note" }, 500);
    }
    try {
      const { data: sowRows } = await admin.from("housing_sow").select("data").eq("unit_id", unitId).limit(1);
      const sowRow = sowRows && (sowRows[0] as Record<string, unknown> | undefined);
      const data = sowRow && (sowRow.data as Record<string, unknown> | undefined);
      const sows = data && Array.isArray(data.sows) ? data.sows as Array<Record<string, unknown>> : null;
      if (sows) {
        const sow = sows.find((s) => s && String(s.project_number) === projectNumber);
        if (sow) {
          if (!Array.isArray(sow.contractorNotes)) sow.contractorNotes = [];
          (sow.contractorNotes as Array<Record<string, unknown>>).push({
            text: noteText, at: nowIso, by: user.phone || contractorId,
          });
          await admin.from("housing_sow").update({ data: data, updated_at: nowIso }).eq("unit_id", unitId);
        }
      }
    } catch (_e) { /* best-effort; the audit row above is the authoritative record */ }
    // Flag it on the staff worklist (no approval needed for notes).
    await recordSubmission({ kind: "note", status: "new", text: noteText });
    return jsonResponse({ ok: true, kind: "note" });
  }

  // Accept: no file, no approval. Record the contractor's acceptance of this work
  // order (and agreement to its terms) onto the SOW record (sow.acceptance) so the
  // staff Maintenance Request modal shows it, and mirror it onto the projection so
  // the portal shows "Accepted" on reload. Audited server-side as
  // 'contractor_accepted' (the staff signature pads were removed).
  if (kind === "accept") {
    const nowIso = new Date().toISOString();
    // Resolve a human name for the record: the caller's own person entry on the
    // contractor, else the contractor's business name, else the phone/email.
    let byName = user.phone || user.email || contractorId;
    try {
      const { data: cRows } = await admin.from("housing_contractors").select("name, data").eq("id", contractorId).limit(1);
      const cRow = cRows && (cRows[0] as Record<string, unknown> | undefined);
      const cData = (cRow && cRow.data && typeof cRow.data === "object") ? cRow.data as Record<string, unknown> : {};
      const ppl = Array.isArray(cData.people) ? cData.people as Array<Record<string, unknown>> : [];
      const apk = phoneKey(user.phone), aek = emailKey(user.email);
      const me = ppl.find((p) => p && ((apk && phoneKey(p.phone) === apk) || (aek && emailKey(p.email) === aek)));
      if (me && me.name) byName = String(me.name);
      else if (cRow && cRow.name) byName = String(cRow.name);
    } catch (_e) { /* keep the phone/email fallback */ }
    const acceptance = { accepted: true, by: byName, byKey: (phoneKey(user.phone) || emailKey(user.email) || ""), contractorId: contractorId, at: nowIso };
    try {
      const { data: sowRows } = await admin.from("housing_sow").select("data").eq("unit_id", unitId).limit(1);
      const sowRow = sowRows && (sowRows[0] as Record<string, unknown> | undefined);
      const data = sowRow && (sowRow.data as Record<string, unknown> | undefined);
      const sows = data && Array.isArray(data.sows) ? data.sows as Array<Record<string, unknown>> : null;
      const sow = sows ? sows.find((s) => s && String(s.project_number) === projectNumber) : null;
      if (!data || !sow) return jsonResponse({ error: "Work order not found" }, 404);
      sow.acceptance = acceptance;
      await admin.from("housing_sow").update({ data: data, updated_at: nowIso }).eq("unit_id", unitId);
    } catch (_e) {
      return jsonResponse({ error: "Could not record acceptance" }, 500);
    }
    // Mirror onto the projection so the portal shows "Accepted" on reload.
    try {
      const woData = (wo.data && typeof wo.data === "object") ? wo.data as Record<string, unknown> : {};
      woData.acceptance = acceptance;
      await admin.from("contractor_work_orders").update({ data: woData, updated_at: nowIso }).eq("id", wo.id);
    } catch (_e) { /* non-fatal */ }
    try {
      await admin.from("housing_audit_log").insert({
        entity_type: "tenant", entity_id: unitId, action: "contractor_accepted",
        detail: JSON.stringify({ by: byName, project_number: projectNumber, source: "contractor_portal", actor_name: user.phone || contractorId }),
        actor: user.phone || user.id, created_at: nowIso,
      });
    } catch (_e) { /* non-fatal */ }
    return jsonResponse({ ok: true, kind: "accept", acceptance: acceptance });
  }

  // Progress: no file, no approval. Write the contractor-reported % to the SOW's
  // work-progress field (sow.progress.percent) so it drives the staff Progress
  // columns immediately, and mirror it onto this work order's projection row so
  // the contractor sees it persist in the portal. Stamped by:'contractor' so a
  // staff reno-progress update can still override it (last write wins).
  if (kind === "progress") {
    const nowIso = new Date().toISOString();
    let newStatus = "in_process";
    try {
      const { data: sowRows } = await admin.from("housing_sow").select("data").eq("unit_id", unitId).limit(1);
      const sowRow = sowRows && (sowRows[0] as Record<string, unknown> | undefined);
      const data = sowRow && (sowRow.data as Record<string, unknown> | undefined);
      const sows = data && Array.isArray(data.sows) ? data.sows as Array<Record<string, unknown>> : null;
      const sow = sows ? sows.find((s) => s && String(s.project_number) === projectNumber) : null;
      if (!data || !sow) return jsonResponse({ error: "Work order not found" }, 404);
      // A completed or cancelled job is locked for progress: staff own the final
      // state. Notes / photos / invoices stay open on it (handled by the other
      // kinds below); only the work-progress slider is frozen.
      if (sow.approval_status === "completed" || sow.cancelled) {
        return jsonResponse({ error: "This job is marked complete. Progress can no longer be changed, but you can still send a final invoice, photos or a note." }, 409);
      }
      const prevProgress = (sow.progress && typeof sow.progress === "object") ? sow.progress as Record<string, unknown> : {};
      sow.progress = Object.assign({}, prevProgress, {
        percent: percent, updatedAt: nowIso, by: "contractor", byName: user.phone || contractorId,
      });
      await admin.from("housing_sow").update({ data: data, updated_at: nowIso }).eq("unit_id", unitId);
      newStatus = cwoStatusFor(sow, percent);
    } catch (_e) {
      return jsonResponse({ error: "Could not save progress" }, 500);
    }
    // Mirror onto the projection so the contractor's portal reflects it on reload,
    // including the recomputed lifecycle status so the job moves between the
    // portal's Active / In process / Awaiting sign-off sections live, without
    // waiting for a staff save. (Best-effort; the SOW write above is authoritative.)
    try {
      const woData = (wo.data && typeof wo.data === "object") ? wo.data as Record<string, unknown> : {};
      woData.progressPercent = percent;
      await admin.from("contractor_work_orders").update({ data: woData, status: newStatus, updated_at: nowIso }).eq("id", wo.id);
    } catch (_e) { /* non-fatal */ }
    try {
      await admin.from("housing_audit_log").insert({
        entity_type: "tenant", entity_id: unitId, action: "contractor_progress",
        detail: JSON.stringify({ percent: percent, project_number: projectNumber, source: "contractor_portal", actor_name: user.phone || contractorId }),
        actor: user.phone || user.id, created_at: nowIso,
      });
    } catch (_e) { /* non-fatal */ }
    return jsonResponse({ ok: true, kind: "progress", percent: percent, status: newStatus });
  }

  // Completion request: the contractor says the work is done. This does NOT
  // complete the job -- housing gives the final sign-off. It flags the SOW
  // (sow.completionRequest), sets progress to 100%, moves the portal status to
  // "awaiting_signoff", and files a staff review item (contractor_submissions,
  // kind=completion, pending) that staff Approve (-> mark complete) or Reject.
  if (kind === "completion") {
    const nowIso = new Date().toISOString();
    const byName = user.phone || contractorId;
    try {
      const { data: sowRows } = await admin.from("housing_sow").select("data").eq("unit_id", unitId).limit(1);
      const sowRow = sowRows && (sowRows[0] as Record<string, unknown> | undefined);
      const data = sowRow && (sowRow.data as Record<string, unknown> | undefined);
      const sows = data && Array.isArray(data.sows) ? data.sows as Array<Record<string, unknown>> : null;
      const sow = sows ? sows.find((s) => s && String(s.project_number) === projectNumber) : null;
      if (!data || !sow) return jsonResponse({ error: "Work order not found" }, 404);
      if (sow.approval_status === "completed" || sow.cancelled) {
        return jsonResponse({ error: "This job is already closed." }, 409);
      }
      const prevProgress = (sow.progress && typeof sow.progress === "object") ? sow.progress as Record<string, unknown> : {};
      sow.progress = Object.assign({}, prevProgress, { percent: 100, updatedAt: nowIso, by: "contractor", byName: byName });
      sow.completionRequest = { at: nowIso, by: "contractor", byName: byName, note: noteText || "" };
      await admin.from("housing_sow").update({ data: data, updated_at: nowIso }).eq("unit_id", unitId);
    } catch (_e) {
      return jsonResponse({ error: "Could not submit the completion request" }, 500);
    }
    // Mirror onto the projection so the portal shows awaiting sign-off on reload.
    try {
      const woData = (wo.data && typeof wo.data === "object") ? wo.data as Record<string, unknown> : {};
      woData.progressPercent = 100;
      woData.completionRequested = true;
      await admin.from("contractor_work_orders").update({ data: woData, status: "awaiting_signoff", updated_at: nowIso }).eq("id", wo.id);
    } catch (_e) { /* non-fatal */ }
    try {
      await admin.from("housing_audit_log").insert({
        entity_type: "tenant", entity_id: unitId, action: "contractor_completion_requested",
        detail: JSON.stringify({ project_number: projectNumber, note: noteText || "", source: "contractor_portal", actor_name: byName }),
        actor: user.phone || user.id, created_at: nowIso,
      });
    } catch (_e) { /* non-fatal */ }
    await recordSubmission({ kind: "completion", status: "pending", text: noteText || "" });
    await notifyStaffOfSubmission(admin, { kind: "completion", contractorId, address: woAddress, amount: null });
    return jsonResponse({ ok: true, kind: "completion", status: "awaiting_signoff" });
  }

  // 3) Decode (size already bounded above).
  let bytes: Uint8Array;
  try {
    const bin = atob(dataBase64);
    bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  } catch (_e) {
    return jsonResponse({ error: "Could not decode file" }, 400);
  }

  // 4) Store it, contractor-scoped (service role). WSIB / insurance proofs file
  //    to the CONTRACTOR record (contractors/<id>/<bucket>/), the exact path the
  //    Contractor card's Documents reads back (_loadCtFilesFromStorage buckets by
  //    path segment 2). Photos / invoices file under the unit's work-order path.
  //    (isCompliance computed once near the top of the handler.)
  const path = isCompliance
    ? "contractors/" + contractorId + "/" + kind + "/" + Date.now() + "_" + filename
    : "contractor-uploads/" + unitId + "/" + projectNumber + "/" + kind + "s/" + Date.now() + "_" + filename;
  const encodedPath = path.split("/").map(encodeURIComponent).join("/");
  const up = await fetch(SUPABASE_URL + "/storage/v1/object/" + STORAGE_BUCKET + "/" + encodedPath, {
    method: "POST",
    headers: {
      "Authorization": "Bearer " + SUPABASE_SERVICE_KEY,
      "apikey": SUPABASE_SERVICE_KEY,
      "Content-Type": contentType,
      "x-upsert": "true",
    },
    body: bytes,
  });
  if (!up.ok) {
    const t = await up.text().catch(() => "");
    return jsonResponse({ error: "Upload failed", detail: t.slice(0, 200) }, 502);
  }

  // 5) Record the file so it appears in staff Documents. Matches sbSaveFileMeta's
  //    file_uploaded audit-row shape; the name is prefixed so staff see it was
  //    contractor-submitted at a glance. Compliance proofs file to the CONTRACTOR
  //    entity (surface on the Contractor card); work files to the unit.
  const namePrefix: Record<string, string> = {
    invoice:   "[Contractor invoice] ",
    photo:     "[Contractor photo] ",
    wsib:      "[Contractor WSIB] ",
    insurance: "[Contractor insurance] ",
  };
  const displayName = (namePrefix[kind] || "[Contractor] ") + filename;
  try {
    await admin.from("housing_audit_log").insert({
      entity_type: isCompliance ? "contractor" : "tenant",
      entity_id:   isCompliance ? contractorId : unitId,
      action:      "file_uploaded",
      detail:      JSON.stringify({
        path: path, name: displayName, size: bytes.length, type: contentType,
        source: "contractor_portal", kind: kind, project_number: projectNumber,
        actor_name: user.phone || contractorId,
      }),
      actor:       user.phone || user.id,
      created_at:  new Date().toISOString(),
    });
  } catch (_e) { /* non-fatal: the file is stored regardless */ }

  // 6) Flag it on the staff worklist. An INVOICE is 'pending' -- staff approve
  //    it on the landing page, which is what creates the payment draw on the SOW
  //    (NOT auto-created here anymore, so nothing enters the payment schedule
  //    without review). A PHOTO is 'new' -- already filed to Documents above, but
  //    flagged so staff know to look.
  const recorded = await recordSubmission({
    kind:      kind,
    status:    (kind === "invoice") ? "pending" : "new",
    amount:    (kind === "invoice") ? amount : null,
    file_path: path,
    file_name: filename,
    file_type: contentType,
  });
  // For an invoice, the review-queue row is the workflow: if it did not record,
  // tell the contractor so they retry rather than believing it was submitted.
  if (kind === "invoice" && !recorded) {
    return jsonResponse({ error: "The invoice was received but could not be queued for review. Please try again." }, 500);
  }

  // Text staff (role-gated, default Housing Manager) for the review/approval
  // kinds -- invoice / WSIB / insurance. No-ops for photos. See the helper.
  await notifyStaffOfSubmission(admin, {
    kind, contractorId, address: woAddress,
    amount: (kind === "invoice") ? amount : null,
  });

  return jsonResponse({ ok: true, name: displayName });
});
