// ========================================================================
// contractor-claim - Contractor Portal B1 identity linkage
// ------------------------------------------------------------------------
// POST (Authorization: Bearer <contractor phone-auth JWT>)
//
// Runs once after a contractor verifies an SMS one-time code. Creates the
// contractor_users mapping (auth.uid() -> contractor_id) ONLY when:
//   (a) an unused contractor_invites row matches the caller's phone, AND
//   (b) that same phone is already listed on the contractor's record
//       (housing_contractors.people[].phone)  -- double anti-impersonation.
// The row is created with the SERVICE ROLE (bypassing RLS); the client can
// never self-link. Idempotent: returns the existing mapping if already linked.
//
// Returns { linked:true, contractor_id } or { linked:false, reason }.
//
// Secrets: auto-injected SUPABASE_URL, SUPABASE_ANON_KEY,
// SUPABASE_SERVICE_ROLE_KEY. ASCII-only source.
// ========================================================================

import { serve } from "https://deno.land/std@0.224.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const SUPABASE_URL         = Deno.env.get("SUPABASE_URL");
const SUPABASE_ANON_KEY    = Deno.env.get("SUPABASE_ANON_KEY");
const SUPABASE_SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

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

// Last 10+ digits, compared digits-only, so +1 705 960-5076 == 7059605076 etc.
function phoneKey(v: unknown): string {
  const d = String(v ?? "").replace(/[^\d]/g, "");
  return d.length > 10 ? d.slice(-10) : d;   // match on the national number
}
// Normalized email for case-insensitive matching ('' when absent/blank).
function emailKey(v: unknown): string {
  return String(v ?? "").trim().toLowerCase();
}

// Compliance (WSIB / liability insurance) summary for the portal's global
// compliance card. The portal cannot read housing_contractors directly (RLS),
// so the claim response carries the contractor's own WSIB / insurance expiry +
// a state the portal uses to decide whether to prompt for a fresh certificate:
//   missing  -> no expiry date on file
//   expired  -> expiry date is in the past
//   valid    -> expiry date is today or later
// These ride inside the housing_contractors `data` jsonb (wsibExpiry/insExpiry).
function complianceState(expiry: string): string {
  if (!expiry) return "missing";
  const today = new Date().toISOString().slice(0, 10);
  return expiry < today ? "expired" : "valid";
}
function computeCompliance(ctData: unknown): Record<string, unknown> {
  const d = (ctData && typeof ctData === "object") ? ctData as Record<string, unknown> : {};
  const wsibExp = String(d.wsibExpiry ?? "").slice(0, 10);
  const insExp  = String(d.insExpiry ?? "").slice(0, 10);
  return {
    wsib:      { expiry: wsibExp || null, state: complianceState(wsibExp) },
    insurance: { expiry: insExp  || null, state: complianceState(insExp) },
  };
}

// Invoice-visibility identity for the portal. Staff mark ONE key contact as the
// account owner on the Contractor card (people[].isOwner); the owner controls
// which teammates may see invoices in the portal (people[].canSeeInvoices).
// Returns the caller's own view (me) and, only when the caller IS the owner, the
// full team so the portal can render per-teammate toggles.
//   - No owner designated yet  -> everyone sees invoices (unchanged behavior).
//   - Owner designated         -> only the owner + granted teammates see them.
// Both live in the housing_contractors `data` jsonb (no migration).
function portalIdentity(ctData: unknown, pKey: string, eKey: string): { me: Record<string, unknown>; team: Array<Record<string, unknown>> | null } {
  const d = (ctData && typeof ctData === "object") ? ctData as Record<string, unknown> : {};
  const people = Array.isArray(d.people) ? d.people as Array<Record<string, unknown>> : [];
  const ownerSet = people.some((p) => p && p.isOwner === true);
  const meEntry = people.find((p) => p && ((pKey && phoneKey(p.phone) === pKey) || (eKey && emailKey(p.email) === eKey)));
  const isOwner = !!(meEntry && meEntry.isOwner === true);
  const canSee  = ownerSet ? (isOwner || !!(meEntry && meEntry.canSeeInvoices === true)) : true;
  const me: Record<string, unknown> = { isOwner: isOwner, canSeeInvoices: canSee, ownerSet: ownerSet };
  let team: Array<Record<string, unknown>> | null = null;
  if (isOwner) {
    team = people
      .filter((p) => p && (phoneKey(p.phone) || emailKey(p.email)))
      .map((p) => ({
        name:           String(p.name || ""),
        key:            phoneKey(p.phone) || emailKey(p.email),
        isOwner:        p.isOwner === true,
        canSeeInvoices: p.isOwner === true || p.canSeeInvoices === true,
      }));
  }
  return { me, team };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST")    return jsonResponse({ error: "Method not allowed" }, 405);

  if (!SUPABASE_URL || !SUPABASE_ANON_KEY || !SUPABASE_SERVICE_KEY) {
    return jsonResponse({ error: "Server not configured" }, 500);
  }

  // Auth: caller must present a valid Supabase (phone-auth) JWT.
  const authHeader = req.headers.get("Authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Missing Authorization header" }, 401);
  }
  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: authErr } = await userClient.auth.getUser();
  if (authErr || !user) {
    return jsonResponse({ error: "Unauthorized", detail: authErr?.message }, 401);
  }

  const admin   = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY);
  const authUid = user.id;
  const pKey    = phoneKey(user.phone);
  const eKey    = emailKey(user.email);

  // Already linked? Idempotent.
  {
    const { data: existing } = await admin
      .from("contractor_users")
      .select("contractor_id, is_active")
      .eq("auth_user_id", authUid)
      .limit(1);
    if (existing && existing.length) {
      const row = existing[0] as Record<string, unknown>;
      if (row.is_active === false) return jsonResponse({ linked: false, reason: "deactivated" });
      // Carry the current compliance summary so the portal's global WSIB /
      // insurance card reflects the latest status on every sign-in / rehydrate,
      // plus the caller's invoice-visibility (me) and, if they're the owner, the
      // team so the owner can manage per-teammate invoice access.
      let compliance: Record<string, unknown> | null = null;
      // Fail open (everyone sees invoices) if the record can't be read.
      let portal: { me: Record<string, unknown>; team: Array<Record<string, unknown>> | null } =
        { me: { isOwner: false, canSeeInvoices: true, ownerSet: false }, team: null };
      try {
        const { data: ctRows } = await admin
          .from("housing_contractors").select("data").eq("id", row.contractor_id).limit(1);
        if (ctRows && ctRows[0]) {
          const cd0 = (ctRows[0] as Record<string, unknown>).data;
          compliance = computeCompliance(cd0);
          portal = portalIdentity(cd0, pKey, eKey);
        }
      } catch (_e) { /* non-fatal: card just won't prompt */ }
      return jsonResponse({ linked: true, contractor_id: row.contractor_id, compliance, me: portal.me, team: portal.team });
    }
  }

  // Identity is the caller's phone (SMS sign-in) OR email (email sign-in).
  if (!pKey && !eKey) return jsonResponse({ linked: false, reason: "no_identity_on_account" });

  // Find unused, unexpired invites, then match by phone OR email.
  const nowIso = new Date().toISOString();
  const { data: invites } = await admin
    .from("contractor_invites")
    .select("id, phone, email, contractor_id, role, invited_by, expires_at, used_at")
    .is("used_at", null);
  const invite = (invites || []).find((iv: Record<string, unknown>) => {
    if (iv.expires_at && String(iv.expires_at) < nowIso) return false;
    if (pKey && phoneKey(iv.phone) === pKey) return true;
    if (eKey && emailKey(iv.email) === eKey)  return true;
    return false;
  });
  if (!invite) return jsonResponse({ linked: false, reason: "no_invite" });

  // Double check: the SAME phone/email must ALSO be on the contractor's record.
  // people / phone / email etc. live inside the housing_contractors `data` jsonb
  // blob (only id/name/trade/status/data are real columns -- see sbSaveContractor
  // / sbLoadContractors), so we read people/email out of `data`, NOT a top-level
  // column. Selecting a non-existent column makes PostgREST error the whole query.
  const { data: ctRows } = await admin
    .from("housing_contractors")
    .select("id, name, data")
    .eq("id", invite.contractor_id)
    .limit(1);
  const ct = ctRows && ctRows[0] as Record<string, unknown> | undefined;
  if (!ct) return jsonResponse({ linked: false, reason: "contractor_not_found" });
  const ctData = (ct.data && typeof ct.data === "object") ? ct.data as Record<string, unknown> : {};
  const people = Array.isArray(ctData.people) ? ctData.people as Array<Record<string, unknown>> : [];
  const onFilePhone = !!pKey && people.some((p) => phoneKey(p.phone) === pKey);
  const onFileEmail = !!eKey && (
    emailKey(ctData.email) === eKey ||
    people.some((p) => emailKey(p.email) === eKey)
  );
  if (!onFilePhone && !onFileEmail) {
    return jsonResponse({ linked: false, reason: "contact_not_on_contractor" });
  }

  // Resolve a display name from the matching key contact (by whichever channel
  // matched), falling back to the contractor name.
  const match = people.find((p) =>
    (onFilePhone && phoneKey(p.phone) === pKey) || (onFileEmail && emailKey(p.email) === eKey)
  );
  const displayName = (match && String(match.name || "")) || "";

  // Create the mapping (service role) and consume the invite.
  const { error: insErr } = await admin.from("contractor_users").insert({
    auth_user_id:  authUid,
    contractor_id: invite.contractor_id,
    display_name:  displayName,
    phone:         user.phone || invite.phone || null,
    email:         user.email || invite.email || null,
    role:          invite.role || "contact",
    is_active:     true,
    invited_by:    invite.invited_by || null,
    created_at:    nowIso,
  });
  if (insErr) {
    return jsonResponse({ error: "Could not link account", detail: insErr.message }, 500);
  }
  await admin.from("contractor_invites").update({ used_at: nowIso }).eq("id", invite.id);

  // Best-effort audit.
  try {
    await admin.from("housing_audit_log").insert({
      entity_type: "contractor",
      entity_id:   String(invite.contractor_id),
      action:      "contractor_portal_claimed",
      detail:      "Portal login linked for " + (displayName || user.phone || user.email || authUid),
      actor:       user.phone || user.email || authUid,
      created_at:  nowIso,
    });
  } catch (_e) { /* non-fatal */ }

  const portal = portalIdentity(ctData, pKey, eKey);
  return jsonResponse({ linked: true, contractor_id: invite.contractor_id, compliance: computeCompliance(ctData), me: portal.me, team: portal.team });
});
