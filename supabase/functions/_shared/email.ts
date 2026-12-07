// Shared outbound-email helper for Edge Functions.
//
// Mirrors the provider logic in send-notification/index.ts so functions that
// cannot use send-notification (e.g. the PUBLIC tenant-mr intake, which has no
// user JWT to present) can still send mail with the same per-nation provider
// selection. Reads the same secrets. Source must stay ASCII-only.
//
// Providers: EMAIL_PROVIDER = "graph" (default) | "resend" | "sendgrid".

export type EmailAttachment = {
  name: string;
  contentType: string;
  contentBytes: string;   // base64 (no data: prefix)
  contentId?: string;     // for inline images referenced by cid:<contentId>
  inline?: boolean;
};

export type EmailMessage = {
  to: string;
  to_name?: string;
  subject: string;
  html: string;      // complete inner HTML body (already branded/wrapped)
  replyTo?: string;
  attachments?: EmailAttachment[];
};

const EMAIL_PROVIDER      = (Deno.env.get("EMAIL_PROVIDER") || "graph").toLowerCase();
const EMAIL_REPLY_TO      = Deno.env.get("EMAIL_REPLY_TO");
const EMAIL_BRAND         = Deno.env.get("EMAIL_BRAND");
const EMAIL_FROM          = Deno.env.get("EMAIL_FROM");
const EMAIL_FROM_NAME     = Deno.env.get("EMAIL_FROM_NAME");

const GRAPH_TENANT_ID     = Deno.env.get("GRAPH_TENANT_ID");
const GRAPH_CLIENT_ID     = Deno.env.get("GRAPH_CLIENT_ID");
const GRAPH_CLIENT_SECRET = Deno.env.get("GRAPH_CLIENT_SECRET");
const GRAPH_FROM_USER     = Deno.env.get("GRAPH_FROM_USER");

const RESEND_API_KEY      = Deno.env.get("RESEND_API_KEY");
const SENDGRID_API_KEY    = Deno.env.get("SENDGRID_API_KEY");

const EMAIL_BRAND_COLOR   = Deno.env.get("EMAIL_BRAND_COLOR");    // optional per-nation header color (hex)
const EMAIL_CONTACT_LINE  = Deno.env.get("EMAIL_CONTACT_LINE");   // optional footer contact line
const EMAIL_LOGO_URL      = Deno.env.get("EMAIL_LOGO_URL");       // optional per-nation header logo (https)
const APP_URL_ENV         = (Deno.env.get("APP_URL") || "").replace(/\/$/, "");

const DEFAULT_REPLY_TO = "housing@clfn.on.ca";
const DEFAULT_BRAND    = "Housing";

// Per-request branding overrides. The public functions (applicant-intake,
// tenant-mr, request-password-reset) have no user JWT and don't go through
// send-notification, so they can't read the nation's live NATION_CONFIG. The
// CLIENT that invokes them DOES have it, so it passes brand / brand_color /
// logo_url in the request body and the function calls setBrandOverrides() once
// at the top. These win over the EMAIL_* secrets, so an email looks identically
// branded whether it came from the staff app or a public portal -- without
// needing per-nation email secrets. Values are validated (hex colour, https
// logo) before use; anything missing falls back to the secret then the default.
let _ovBrand = "", _ovColor = "", _ovLogo = "", _ovContact = "", _ovLogoData = "";
export function setBrandOverrides(o: { brand?: unknown; brandColor?: unknown; logoUrl?: unknown; contactLine?: unknown; logoData?: unknown }): void {
  const b = String((o && o.brand) ?? "").trim();          if (b) _ovBrand = b.slice(0, 80);
  const c = String((o && o.brandColor) ?? "").trim();     if (/^#[0-9a-fA-F]{6}$/.test(c)) _ovColor = c;
  const l = String((o && o.logoUrl) ?? "").trim();        if (/^https:\/\//i.test(l)) _ovLogo = l;
  const t = String((o && o.contactLine) ?? "").trim();    if (t) _ovContact = t.slice(0, 200);
  // The nation's OWN logo is a data: URL (mail clients strip those from HTML),
  // so it is sent as an INLINE attachment the shell references by cid: instead.
  const d = String((o && (o as { logoData?: unknown }).logoData) ?? "").trim();
  if (/^data:image\/[a-z0-9.+-]+;base64,/i.test(d) && d.length <= 700 * 1024) _ovLogoData = d;
}

// The inline logo (cid:nationlogo) attachment built from the nation's data-URL
// logo, or null when there is none / it is unusable (SVG, oversized, malformed).
// Gmail does not render SVG <img>, so SVG is skipped (the https logo shows instead).
const LOGO_CID = "nationlogo";
export function brandedLogoAttachment(): EmailAttachment | null {
  const m = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(_ovLogoData);
  if (!m) return null;
  const ct = m[1].toLowerCase();
  if (ct === "image/svg+xml" || ct === "image/svg") return null;
  const b64 = m[2].replace(/\s+/g, "");
  if (b64.length < 64 || b64.length > 500 * 1024) return null;
  const ext = ct === "image/png" ? "png" : ct === "image/jpeg" ? "jpg" : ct === "image/gif" ? "gif" : "png";
  return { name: "logo." + ext, contentType: ct, contentBytes: b64, contentId: LOGO_CID, inline: true };
}

export function emailBrand(): string  { return _ovBrand || EMAIL_BRAND || DEFAULT_BRAND; }
export function emailReplyTo(): string { return EMAIL_REPLY_TO || DEFAULT_REPLY_TO; }

// True only if the configured provider has all its secrets. Lets callers skip
// silently (never error) when a nation has not set up email yet.
export function emailConfigured(): boolean {
  if (EMAIL_PROVIDER === "graph") {
    return !!(GRAPH_TENANT_ID && GRAPH_CLIENT_ID && GRAPH_CLIENT_SECRET && GRAPH_FROM_USER);
  }
  if (EMAIL_PROVIDER === "resend")   return !!(RESEND_API_KEY && EMAIL_FROM);
  if (EMAIL_PROVIDER === "sendgrid") return !!(SENDGRID_API_KEY && EMAIL_FROM);
  return false;
}

export function escapeHtml(s: unknown): string {
  return String(s ?? "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

export function isValidEmail(s: unknown): boolean {
  return typeof s === "string" && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s.trim());
}

// Only allow auth-link redirects back to our own hosts (defense in depth;
// GoTrue additionally enforces the dashboard Redirect URLs allowlist when
// minting the link). One definition shared by every link-sending function --
// a bare ^https?:// check accepts arbitrary attacker hosts.
export function isSafeRedirect(u: string): boolean {
  try {
    const url = new URL(u);
    const h = url.hostname;
    const localOk = (h === "localhost" || h === "127.0.0.1");
    if (url.protocol !== "https:" && !localOk) return false;
    return h === "fnhub.app" || h.endsWith(".fnhub.app") || localOk;
  } catch { return false; }
}

// Black or white text, whichever reads on the given background (mirrors
// send-notification's readableTextColor). Exported so link-sending functions
// can build brand-colour buttons with legible text.
export function readableTextColor(hex: string): string {
  const m = String(hex || "").trim().match(/^#?([0-9a-fA-F]{6})$/);
  if (!m) return "#ffffff";
  const n = parseInt(m[1], 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return lum > 150 ? "#111827" : "#ffffff";
}

// The nation's brand colour from the EMAIL_BRAND_COLOR secret (validated
// hex), neutral dark-slate fallback.
export function emailBrandColor(): string {
  if (_ovColor) return _ovColor;
  const raw = String(EMAIL_BRAND_COLOR || "").trim();
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw : "#1f2937";
}
// The nation's header logo URL: an explicit EMAIL_LOGO_URL secret wins, else the
// app icon served at the nation's own APP_URL (so the branded shell carries the
// logo without extra config once APP_URL is set). Must be https; '' = no logo
// (shell renders the name only). Data: URIs are deliberately NOT used -- Gmail
// and Outlook strip them, so a logo must be hosted.
export function emailLogoUrl(): string {
  if (_ovLogo) return _ovLogo;
  const explicit = String(EMAIL_LOGO_URL || "").trim();
  if (/^https:\/\//i.test(explicit)) return explicit;
  if (APP_URL_ENV && /^https:\/\//i.test(APP_URL_ENV)) return APP_URL_ENV + "/icon-192.png";
  return "";
}
// Brand-colour CTA button with luminance-picked text (a yellow brand needs
// black text, a dark one white). The ONE surface a brand fill belongs on.
export function emailButton(href: string, label: string): string {
  const bg = emailBrandColor();
  const fg = readableTextColor(bg);
  return '<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="border-radius:8px;background:' + bg + ';">' +
    '<a href="' + escapeHtml(href) + '" style="display:inline-block;padding:12px 24px;font-size:15px;font-weight:700;color:' + fg + ';text-decoration:none;border-radius:8px;">' + escapeHtml(label) + '</a>' +
    '</td></tr></table>';
}
// Give unstyled <a> tags a brand-safe look (near-black, bold, underlined) so
// nothing falls to a mail client's own link colour.
function styleBareLinks(html: string): string {
  return String(html || "").replace(/<a (?![^>]*style=)/gi,
    '<a style="color:#111827;font-weight:700;text-decoration:underline;" ');
}
// Escape the contact line and pre-link email addresses so client auto-linkers
// (which paint their own colours) leave the footer on-palette.
function contactLineHtml(text: string): string {
  return escapeHtml(text).replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    (m) => '<a href="mailto:' + m + '" style="color:#6b7280;text-decoration:underline;">' + m + '</a>');
}

// Wrap inner content in the SAME nation-branded shell send-notification uses
// so emails sent by the public functions (applicant confirmation, tenant
// maintenance intake, password reset) look identical to every other app
// email. Branding comes from per-nation secrets: EMAIL_BRAND (name),
// EMAIL_BRAND_COLOR (rule hex, optional) and EMAIL_CONTACT_LINE (optional);
// safe neutral fallbacks keep it working where those are not set.
// BRAND RULE: the accent is a RULE, never an area -- white header, name in
// black, thick brand-colour rule beneath (no filled colour band); fills are
// reserved for buttons (emailButton).
export function renderBrandedEmail(subject: string, innerHtml: string): string {
  const name = escapeHtml(emailBrand());
  const rule = emailBrandColor();
  // Prefer the nation's own logo as an inline cid image; fall back to the https logo.
  const logo = brandedLogoAttachment() ? ("cid:" + LOGO_CID) : emailLogoUrl();
  const logoImg = logo
    ? '<img src="' + escapeHtml(logo) + '" alt="" width="42" height="42" style="display:block;border:0;outline:none;text-decoration:none;border-radius:10px;margin:0 0 10px;"/>'
    : '';
  const contactLine = _ovContact || EMAIL_CONTACT_LINE || "";
  const contact = contactLine ? (contactLineHtml(contactLine) + "<br/>") : "";
  return '' +
'<!doctype html><html><head><meta charset="utf-8"/>' +
'<meta name="viewport" content="width=device-width,initial-scale=1"/>' +
// Opt the email OUT of a mail client's automatic dark-mode inversion. This is a
// deliberately LIGHT design (white card, black text, brand-colour rule); without
// these declarations Apple Mail / Outlook force-darken it, which muddies the card
// AND drops the logo's contrast so it reads as an empty box. Declaring light-only
// keeps it rendering as designed on every client that honours color-scheme.
'<meta name="color-scheme" content="light"/>' +
'<meta name="supported-color-schemes" content="light"/>' +
'<style>:root{color-scheme:light;supported-color-schemes:light;}</style>' +
'</head>' +
'<body style="margin:0;padding:0;background:#f4f5f7;">' +
'<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f5f7;">' +
'<tr><td align="center" style="padding:24px 12px;">' +
'<table role="presentation" cellpadding="0" cellspacing="0" width="600" style="width:600px;max-width:100%;background:#ffffff;border:1px solid #e5e7eb;border-radius:10px;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,Helvetica,Arial,sans-serif;">' +
'<tr><td style="background:#ffffff;padding:20px 28px 16px;border-bottom:4px solid ' + rule + ';">' +
logoImg +
'<span style="font-size:16px;font-weight:700;letter-spacing:.4px;color:#111827;">' + name + '</span>' +
'</td></tr>' +
'<tr><td style="padding:26px 28px 8px;">' +
'<h1 style="font-size:19px;line-height:1.3;margin:0 0 16px;color:#111827;font-weight:700;">' + escapeHtml(subject) + '</h1>' +
'<div style="font-size:14px;line-height:1.65;color:#374151;">' + styleBareLinks(innerHtml) + '</div>' +
'</td></tr>' +
'<tr><td style="padding:18px 28px 22px;background:#ffffff;border-top:1px solid #e5e7eb;">' +
'<div style="font-size:12px;line-height:1.6;color:#6b7280;">' +
'<strong style="color:#374151;">' + name + '</strong><br/>' + contact +
'This is an automated notification. Reply to this email to reach the housing team.' +
'</div></td></tr>' +
'</table></td></tr></table></body></html>';
}

let _cachedToken: { access_token: string; expires_at: number } | null = null;
async function getGraphToken(): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  if (_cachedToken && _cachedToken.expires_at - 60 > now) return _cachedToken.access_token;
  const tokenUrl = "https://login.microsoftonline.com/" + GRAPH_TENANT_ID + "/oauth2/v2.0/token";
  const body = new URLSearchParams({
    client_id: GRAPH_CLIENT_ID!, client_secret: GRAPH_CLIENT_SECRET!,
    scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials",
  });
  const r = await fetch(tokenUrl, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: body.toString(),
  });
  const data = await r.json();
  if (!r.ok || !data.access_token) throw new Error("Token endpoint " + r.status + ": " + JSON.stringify(data));
  _cachedToken = { access_token: data.access_token, expires_at: now + (data.expires_in || 3600) };
  return data.access_token;
}

async function sendViaGraph(m: EmailMessage): Promise<void> {
  const token = await getGraphToken();
  const sendUrl = "https://graph.microsoft.com/v1.0/users/" + encodeURIComponent(GRAPH_FROM_USER!) + "/sendMail";
  const graphMessage: Record<string, unknown> = {
    subject: m.subject,
    body: { contentType: "HTML", content: m.html },
    toRecipients: [{ emailAddress: { address: m.to, name: m.to_name || undefined } }],
    replyTo: [{ emailAddress: { address: m.replyTo || emailReplyTo() } }],
  };
  if (m.attachments && m.attachments.length) {
    graphMessage.attachments = m.attachments.map((a) => ({
      "@odata.type": "#microsoft.graph.fileAttachment",
      name: a.name, contentType: a.contentType, contentBytes: a.contentBytes,
      contentId: a.contentId || undefined, isInline: !!a.inline,
    }));
  }
  const r = await fetch(sendUrl, {
    method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify({ message: graphMessage, saveToSentItems: true }),
  });
  if (r.status !== 202) throw new Error("Graph " + r.status + ": " + (await r.text()));
}

async function sendViaResend(m: EmailMessage): Promise<void> {
  const from = EMAIL_FROM_NAME ? (EMAIL_FROM_NAME + " <" + EMAIL_FROM + ">") : EMAIL_FROM!;
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: "Bearer " + RESEND_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      from, to: [m.to], subject: m.subject, html: m.html, reply_to: m.replyTo || emailReplyTo(),
      attachments: (m.attachments && m.attachments.length)
        ? m.attachments.map((a) => ({ filename: a.name, content: a.contentBytes, content_type: a.contentType, content_id: a.contentId || undefined }))
        : undefined,
    }),
  });
  if (!r.ok) throw new Error("Resend " + r.status + ": " + (await r.text()));
}

async function sendViaSendgrid(m: EmailMessage): Promise<void> {
  const r = await fetch("https://api.sendgrid.com/v3/mail/send", {
    method: "POST",
    headers: { Authorization: "Bearer " + SENDGRID_API_KEY, "Content-Type": "application/json" },
    body: JSON.stringify({
      personalizations: [{ to: [{ email: m.to, name: m.to_name || undefined }] }],
      from: { email: EMAIL_FROM!, name: EMAIL_FROM_NAME || undefined },
      reply_to: { email: m.replyTo || emailReplyTo() },
      subject: m.subject,
      content: [{ type: "text/html", value: m.html }],
      attachments: (m.attachments && m.attachments.length)
        ? m.attachments.map((a) => ({ content: a.contentBytes, type: a.contentType, filename: a.name, disposition: a.inline ? "inline" : "attachment", content_id: a.contentId || undefined }))
        : undefined,
    }),
  });
  if (r.status !== 202 && !r.ok) throw new Error("SendGrid " + r.status + ": " + (await r.text()));
}

// Send one message via the configured provider. Throws on failure.
export async function sendEmail(m: EmailMessage): Promise<void> {
  if (EMAIL_PROVIDER === "graph")         return sendViaGraph(m);
  if (EMAIL_PROVIDER === "resend")        return sendViaResend(m);
  if (EMAIL_PROVIDER === "sendgrid")      return sendViaSendgrid(m);
  throw new Error("Unknown EMAIL_PROVIDER: " + EMAIL_PROVIDER);
}

// Send to many recipients SERIALLY (Graph throttles ~4 concurrent sendMail).
// Never throws: returns how many sent so callers stay best-effort.
export async function sendEmailSerially(
  recipients: Array<{ to: string; to_name?: string }>,
  build: (r: { to: string; to_name?: string }) => { subject: string; html: string; replyTo?: string; attachments?: EmailAttachment[] },
): Promise<number> {
  let sent = 0;
  for (const r of recipients) {
    try {
      const parts = build(r);
      await sendEmail({ to: r.to, to_name: r.to_name, subject: parts.subject, html: parts.html, replyTo: parts.replyTo, attachments: parts.attachments });
      sent++;
    } catch (e) {
      console.warn("[email] send failed to " + r.to + ": " + (e as Error).message);
    }
  }
  return sent;
}
