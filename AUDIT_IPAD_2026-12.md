# iPad compatibility audit — December 2026

Scope: the nation app (all root pages), the two portals, and the admin control
plane, checked for iPadOS Safari (in the browser and installed to the Home
Screen), touch and Apple Pencil input, and tablet screen widths.

Method: a code review of every page, stylesheet and script, plus a live,
view-only pass of `clfn.fnhub.app` signed in as the ED. The live pass emulated
iPad screen sizes in the desktop app's browser, which is Chromium, not Safari:
- iPad mini 744×1133
- iPad Air 820×1180 and 1180×820
- iPad Pro 12.9″ 1366×1024
- a Split View window at 507×1024

Layout findings carry over to a real iPad. Safari-only behaviour (H1, H2, M1,
M2) still needs a real device to confirm.

## High

### H1. Funder claim export only delivers the summary PDF on iPad
`projects-init.js` `_prjExportRequestFiles` (≈2606) saves the claim summary
PDF (`doc.save`, ≈2745) and then downloads each compliance document in a loop
(`_prjDownloadDoc`, ≈2633). On iPad Safari a download previews the file and
suspends the page's scripts. The app documents this itself
(`shared-contract.js` ≈256), so the loop never gets past the first file. A
payment-request package exported on an iPad arrives without its invoices, EFT
confirmations or bank statements.

Fix: deliver the package as one file, either a zip (e.g. JSZip from the
allowlisted cdnjs) or one merged PDF (pdf-lib is already used by the TIC). A
simpler alternative is to show a list of per-document Download buttons, one
tap each.

**Fixed (Dec 12):** on iPad / iPhone the export now builds ONE zip,
`<CP>_<REQ>_ClaimPackage.zip`, holding the summary PDF and every supporting
document once, each named exactly as the PDF's "Supporting Documents" index
lists it, and downloads that single file. JSZip 3.10.1 is lazy-loaded from
cdnjs (already allowed by the CSP; verified loading on the live site). If the
zip can't be built it falls back to the old one-by-one downloads. Desktop is
unchanged. Confirm on a real iPad with a saved payment request.

### H2. Opening a stored file can be blocked as a pop-up (verify on a device)
Several "open file" actions fetch a signed link first and only then call
`window.open`. Safari's pop-up blocker is on by default on iPad and usually
blocks a new tab that isn't opened directly in the tap, so the tap appears to
do nothing. Affected:
- `shared.js` ≈2580 and ≈2672: every Document Library (open by file name,
  film-strip fallback). This is the most used.
- `projects-init.js` ≈833, ≈2087, ≈2154, ≈2356: grant agreements and expense
  documents.
- `housing-modals-sow.js` ≈138, ≈4114: Maintenance Request files and payment
  draw invoices.
- `shared-data.js` ≈5117: contractor submissions on the worklist.

The app already uses the safe pattern elsewhere: `shared-data.js` ≈9375 and
`mail-init.js` ≈314 open a blank tab during the tap, then point it at the link.
**Fixed (Dec 12):** a shared helper, `window.openPendingTab()` in
`shared.js`, opens the blank tab inside the tap and then sends it to the link,
or closes it if the fetch fails. All of the nation-app sites above now use it.
Still to do: confirm on a real iPad. The admin control plane has the same
pattern in 5 places (`admin/admin.js` ≈4481, ≈4488, ≈5540;
`admin/bookkeeping.js` ≈448; `admin/reseller.js` ≈463), which haven't been
changed.

### H3. The floating AI button covers the Save button (confirmed live)
The ✦ AI launcher (`ai-assistant.js` ≈225, `#ai_launcher`,
`position:fixed; right:20px; bottom:20px; z-index:1190`) sits on top of the
footer's primary button in every full-screen card. Tapping the right half of
Save opens the AI chat instead of saving.

| Card | Button covered | iPad mini | Air portrait | Air landscape | Pro 12.9″ landscape |
|---|---|---|---|---|---|
| Edit Unit | Save Changes | covered | covered | covered | clear |
| Maintenance Request | Save Draft | — | clear | covered | — |
| Tenant card (TIC) | Flag for Review | — | covered | covered | — |
| Capital Project | Save Project | — | covered | — | — |

"—" means not measured. The same overlap will occur on any desktop window
narrower than about 1,300px.

**Fixed (Dec 12):** `ai-assistant.js` now hides the launcher while any
`.tic-shell` card is on screen (`_aiWatchCards` / `_aiSyncLauncherToCards`)
and shows it again when the card closes.

## Medium

### M1. Unsent offline saves can be wiped on a little-used iPad
iPad Safari deletes a site's stored data (localStorage, IndexedDB) after 7 days
of Safari use without the site being visited. That would wipe the degraded-mode
save queue and the offline file queue (`clfn_offline_files`). Apps installed to
the Home Screen are exempt, and the manifest already supports it
(`display: standalone`).

Fix: have field iPads install the app to the Home Screen and say so in Help &
Training. Optionally, warn when queued items are older than a few days.

**Mitigated (Dec 12):** an "Add this app to your Home Screen" prompt
(`maybeShowInstallHint`, shared.js) now appears on phones and tablets that
aren't already running the installed app: on the staff home screen and on the
contractor portal's work-order list. iPhone/iPad gets Share -> Add to Home
Screen steps plus the 7-day reason; Android gets a one-tap Install button
when the browser offers one, else menu steps. "Not now" hides it for 14 days,
"Don't show again" for good (separately per app). Help & Training now has a
"Using the app on a phone or tablet" section (Help & Training SOP, with
pointers in the Contractor Portal SOP and Contractor guide). Stale-queue
warning added too: `checkStaleOfflineQueue` (shared-data.js) runs 10 s after a
staff page loads and, if any of the signed-in user's unsynced saves or offline
files has waited 3+ days (`queuedAt`, now kept across retries), shows a
persistent message telling them to get online, plus the Home Screen advice on
an iPad/iPhone in the browser.

### M2. Bottom bars may sit under the home indicator in Home Screen mode
14 pages set `viewport-fit=cover`, but only `housing.css` (and the admin
panel) pads for `env(safe-area-inset-*)`. On iPads without a Home button,
installed to the Home Screen, bottom-fixed elements can sit under the home
indicator: modal footers (`.tic-footer`, `.modal-footer`, where Save lives)
and the message box.

Fix: add `padding-bottom: env(safe-area-inset-bottom)` to the shared footer
classes. Verify on a device.

**Fixed (Dec 12):** the home-indicator inset is now added to the bottom
padding of `.tic-footer` (all cards, incl. the phone variant),
`.modal-footer`, the application wizard's progress footer, and lifts the
scorecard's sticky action bar; the floating AI button, AI chat panel and
Help button sit above it too. The inset is 0 everywhere except an installed
Home Screen app on a device without a Home button, so nothing changes in
the browser (verified live: values resolve to the old 14px / 20px). The
message box is top-right and needs no change. Confirm in Home Screen mode on
a real iPad.

### M3. Tablet layout: mostly fits, with hidden tabs and a clipped table
Live results:
- **No page scrolls sideways** at any iPad size, including the 507px Split
  View window. This held on the home hub, Inventory, Tenants, the Housing
  Waitlist and Capital Projects. The header collapses to the ☰ menu.
- **Card tab bars run off-screen in portrait.** Edit Unit, the TIC and the
  Maintenance Request tab rows are 1,082–1,228px wide in a 712–788px card. The
  last tabs (Documents, Map & Photos, Unit History, Health & Safety) are hidden
  until the user swipes the tab row, and nothing hints that it scrolls. Fix: a
  fade or arrow at the scrolling edge, or wrap the tabs onto two lines below
  ~900px.
- **The Inventory table is clipped in portrait.** The 11-column table is
  800px wide in a 697–769px card, so the row action icons sit half off the
  right edge and need a sideways swipe. Cards view avoids it. Fix: drop or
  stack lower-value columns below ~900px, or default to Cards on tablets.
- **Fixed (Dec 12), tab rows + Inventory table.** Card tab rows now wrap onto
  a second line between 601 and 1024px (housing.css); phones keep the
  swipeable row. Verified live at 744px: Edit Unit, the TIC and the
  Maintenance Request each show all 10 tabs on 2 rows, none off-screen. The
  Inventory table's fixed column widths are tightened at 701-960px
  (shared.css; Address 200 -> 150px etc.), so it now fits the card exactly at
  744, 820 and 834px (697 / 769 / 782px) with no sideways scroll and the row
  actions fully visible; long addresses truncate with "…".
- **Minor:** in 3-column card grids (Tenants, Waitlist) at portrait width, long
  names truncate ("Joyce Suth…") and the Maintenance/Files buttons crowd. The
  TIC's 7-tile info strip leaves a lone tile and an empty grey block in
  portrait.
- **Fixed (Dec 12), card grids + TIC strip.** The shared card grid
  (`_cardGrid`, housing-views.js; Inventory, Match/Waitlist, Tenants,
  Contractors, Renovations) now uses a 280px minimum (was 240), so iPad
  portrait gets two roomy columns instead of three cramped ones; card titles
  can wrap to two lines before "…"; tile buttons keep full touch height but
  have tighter side padding. Verified with sample cards at 697-1230px: no
  clipped names, all three tenant buttons on one 36px row at every width.
  The TIC strip (`#ticModal`, 7 tiles on Tenants / 8 on the home page) now
  flex-wraps so each row fills: one row on desktop, 4+3 / 4+4 on tablets,
  rows of 2 on phones, and the collapsed icon row stays one line; no empty
  cells at 375, 744 or 1366px. Confirmed live (Dec 13, iPad Air portrait, view
  only): Tenants Cards shows 2 per row for all 268 tenants, no clipped names,
  every card's buttons on one row; the TIC strip shows 4+3 with no empty cells.

The Finance page wasn't checked: it redirected to the home screen for this
account, so the Finance module appears to be off for this nation.

## Low

- **L1. iPads are recorded as Macs on support tickets.** iPadOS identifies
  itself as a Mac, so `support-widget.js` ≈343–356 and `admin/admin.js`
  ≈3388–3395 label iPads "macOS / Desktop". Fix: treat a Mac report with
  `navigator.maxTouchPoints > 1` as an iPad.
  **Fixed (Dec 12):** the widget's `_device()` now labels a multi-touch "Mac"
  as Tablet / iPadOS (and Android without "Mobile" as Tablet), and saves
  `touch_points` with the ticket. The admin `psDevice()` corrects older
  tickets too: a macOS ticket whose context says touch was available is shown
  as Tablet / iPadOS. Tested against iPad (new and old), iPhone, Mac, Android
  phone and tablet, and Windows user agents.
- **L2. Hover colours stick after a tap.** About 30 inline
  `onmouseover`/`onmouseout` style swaps (mostly `shared-data.js`, also
  `tenants.html`) leave the hover look on after a tap until the user taps
  elsewhere. Cosmetic. Move them to CSS `:hover` inside `@media (hover: hover)`.
  **Fixed (Dec 13):** instead of rewriting each handler, one shared listener
  in shared.js: after a finger/Pencil tap (pointerdown with a non-mouse
  pointerType), each hovered element's own `onmouseout` runs 250 ms later, so
  the tap still flashes the hover look and then it clears. All 28 handlers only
  reset `this.style`. Mouse hover is untouched. Covers future inline hover
  handlers too. Tested locally: touch and Pencil taps clear, mouse hover stays.
- **L3. Tooltips can't be seen on touch.** 73 long `title="…"` tooltips are
  invisible on a touchscreen. Any that carry real instructions should be
  visible text instead.
  **Fixed (Dec 13):** one shared touch-only handler in shared.js covers every
  `title` tooltip (all 73 long ones and the short ones): tapping into a field
  with a title shows it as a hint bubble (the ~13 field tooltips are the real
  instructions, e.g. the original Application Date); pressing and holding any
  other titled element ~0.5 s shows its tooltip, and the release doesn't also
  press the button. The bubble closes on the next touch, scroll, blur or after
  6 s. Kept off desktop so mouse users keep the normal tooltip and screens
  aren't cluttered. Tested locally: quick tap still clicks with no bubble; hold
  shows it and swallows the click; drag/scroll cancels; titled field shows its
  hint below the field, untitled field none; mouse unaffected. (The test
  browser doesn't fire native focus events while in the background, so the
  field hint was checked with a dispatched focus event.)
- **L4. (Not iPad-specific, noticed in passing.)** Every page logs a CSP error
  because Cloudflare Web Analytics injects `static.cloudflareinsights.com`,
  which `script-src` doesn't allow. Either allowlist it in `_headers` or turn
  Web Analytics off for the zone.
  **Decision (Dec 12): turn Web Analytics off** in the Cloudflare dashboard
  rather than allowlist it, so no page-visit data leaves the nation's control
  (OCAP). No code change: the CSP stays as is. It affects both clfn.fnhub.app
  and admin.fnhub.app (one fnhub.app setting). **Done (Dec 13):** Real User
  Measurements set to Disable for fnhub.app; verified the beacon is no longer
  injected on clfn.fnhub.app or admin.fnhub.app and the CSP error is gone.

## Already in good shape
- Every page has a proper viewport tag. Pinch-zoom is not disabled.
- Signature pads use `touch-action: none` plus touch events, so finger and
  Apple Pencil both work.
- Milestone drag-reorder uses pointer events with pointer capture and handles
  `pointercancel`.
- The nav dropdowns, row menus and search dropdown all open on tap. No menu
  depends on hover.
- Every upload drop zone also has tap-to-choose.
- Contract, agreement and work-order PDFs file and email first and download
  last (`fileContractPdf`, the TIC, the RFQ and the SOW), so the iPad download
  suspension doesn't lose work there.
- iOS date-field quirks and text autosizing are already handled in
  `shared.css`.
- The PWA manifest and `apple-touch-icon` are set up for Home Screen install.
- No feature is gated on browser or device sniffing.

## Still to check (needs a real iPad)
The full step-by-step device test is in `IPAD_TEST_CHECKLIST_2026-12.md`.
- H1: export a payment request and confirm only the summary PDF arrives.
- H2: open a PDF from a Document Library and watch for a blocked pop-up.
- M2: install to the Home Screen and check the bottom bars.
- The on-screen keyboard: does it cover a focused field near the bottom of a
  card?
- The Finance module, if it's enabled for a nation that uses iPads.

---

# Part 2: PDF generation and signing on iPad

Method: a code review of every PDF generator (jsPDF in 10 files, pdf-lib for
the lease template), every print path, and every signature/initials pad, plus
a live, view-only look at the TIC residential lease agreement (7 pads) at
iPad mini, Air portrait and Air landscape sizes. Nothing was generated, saved
or signed.

## High

### P1. Signatures and initials are saved squashed sideways
Every pad has a fixed bitmap size, for example `width="400" height="70"` for
lease initials and 560–700 wide for signatures, but is displayed at
`width:100%`. The drawing code maps touches into the bitmap correctly, so the
saved image is the user's mark compressed by the stretch factor. Measured live
in the lease agreement, which is a fixed 700px card at every iPad size:

| Pad | Bitmap | Shown | Saved mark vs. drawn |
|---|---|---|---|
| Clause initials (`ls_init_*`, ×5) | 400×70 | 627×70 | **36% narrower** (×1.57) |
| Tenant / staff signature | 600×90 | 653×90 | 8% narrower (×1.09) |

The same pattern applies to the Maintenance Request and Contractor card
signatures, the application wizard (`sig_canvas_*`), the RFQ contract pads,
the hydro consent pad and the User Agreement pad. The bitmaps also ignore
`devicePixelRatio`, so strokes are soft on Retina screens.

It isn't iPad-only, but it's most visible there, where people sign with a
finger or Apple Pencil.

**Fixed (Dec 12).** The PDF boxes had the same problem: each generator
stretched the image into a fixed box (e.g. 28×8 mm for lease initials), which
squashed it a further ~40%. New helpers in shared.js, used by both pad types
and every signature placement:
- `sigFitPad` sizes a blank pad's bitmap to its on-screen size ×
  `devicePixelRatio` at the first stroke (never touches a pad with ink).
- `sigExportPng` saves just the inked area, in its true shape.
- `pdfAddSig` fits the image inside the PDF box without stretching (left
  edge, on the line); the pdf-lib lease template does the same.
- Reloaded drafts and saved contractor/Maintenance Request signatures are
  drawn back without stretching (`sigDrawFit`).

Verified live (iPad Air portrait, view only): a 50×50 circle on a lease
initials pad now saves 122×121 px (was squashed to ~0.64), lands 8×8 mm in
the 28×8 mm box, and reloads round. Signatures saved before this fix keep
their old squash. Still to confirm with Apple Pencil on a real iPad.

## Medium

### P2. Printing through a hidden frame probably fails on iPad (verify)
The Score Report and the RFQ preview print via `triggerPrint()`
(shared-data.js ≈12519), and finance vouchers via a 0×0 frame
(finance-vouchers.js ≈342). Both call `print()` inside a hidden iframe. iPad
Safari has long printed the parent page instead of the frame, or nothing.

**Fixed (Dec 12):** on iPad / iPhone (`isAppleTouchDevice()`, which also
catches iPadOS reporting itself as a Mac), both now print from a new tab
opened inside the tap (`printDocInTab()` in shared.js); if that tab is
blocked they fall back to the old hidden frame. Desktop browsers are
unchanged. Not testable here (pop-ups are blocked and the pane can't pose as
an iPad); confirm with a Score Report, an RFQ preview and, where Finance is
on, a voucher.

### P3. QR key tags and metal labels open their print window too late
`_keyPrintTags` (shared-data.js ≈1306–1331) and labels.js `_printHtml`
(≈481–506) load the QR library and render the codes first, then call
`window.open`. On iPad the pop-up blocker will usually stop it, so nothing
prints. Fix: open the window first, during the tap, then write into it.

**Fixed (Dec 12):** both now open the print window first, inside the tap,
showing "Preparing…" while the QR codes load, then write the tags or
labels into it. If the window is closed meanwhile it stops quietly; if the
QR library can't load (offline), the labels window closes with a message.
Not testable here (the browser pane blocks scripted pop-ups); confirm on a
real iPad.

### P4. User Agreement "Print" can silently do nothing
user-agreement.js ≈276 calls jsPDF `output('dataurlnewwindow')` after loading
jsPDF. If the pop-up is blocked, jsPDF returns `null` without throwing, so the
download fallback never runs. Even when the tab opens, iPad Safari shows a PDF
inside an iframe as its first page only.

**Fixed (Dec 12):** Print now opens a tab inside the click (`openPendingTab`,
which also reports `ok` when the tab opened), then sends it to the PDF as a
blob URL, so iPad shows every page. If no tab could open, it downloads the
PDF instead; if jsPDF can't load or the PDF can't be built, the blank tab
closes and a message shows. Confirm on a real iPad.

### P5. The pads make the lease agreement hard to scroll on iPad
The pads block scrolling (`touch-action:none`) so that signing doesn't move
the page. In the lease agreement they fill 90% of the form's width (627 of
700px): 7 pads, ~530px of a 2,511px form. A swipe that starts on a pad draws a
stroke instead of scrolling, and there's only a thin margin to scroll from.

**Fixed (Dec 12):** agreement pads are capped at 340px (initials) and 480px
(signatures) in housing.css, in the residential lease and the second TIC
agreement form. Verified live at iPad mini width: each initials pad leaves a
327px lane to swipe in, each signature pad 200px, and signing still works.
Still to confirm by swiping on a real iPad.

## Low
- **P6.** Print previews built by the letterhead helper (`ctx.openDoc`,
  notifications.js ≈1767: Work Order print, application preview) open a
  `blob:` tab after async work. If iPad blocks it, they fall back to a
  download, so it still works, just as a download instead of a preview.
- **P7.** Pads read `touches[0]` and don't handle `touchcancel`, so a resting
  palm can start a stroke. Minor. Clear and redraw already exist.
  **Fixed (Dec 13):** both pad engines (`_initSigPad`, `SigWidget`) now use a
  shared `sigTouchTracker()` (shared.js): a stroke follows only the touch that
  started it, other touches (palm, second finger) are ignored until it lifts,
  very large contacts (radius > 40px) never start a stroke, an Apple Pencil on
  a pad makes it ignore finger/palm touches, and `touchcancel` ends the stroke.
  Tested with simulated touches on both engines: normal stroke, palm mid-stroke,
  second finger, palm alone, cancel, Pencil + resting palm, and mouse. Confirm
  with a real Apple Pencil.
  **Fixed (Dec 13):** on an iPad/iPhone the letterhead print buttons
  (application preview, Maintenance Request, Contractor Agreement print +
  dialog Preview, Work Order) now pre-open the preview tab inside the tap
  (`pdfPreviewBegin`, shared.js) and `_makePdfDoc`'s `openDoc` points it at the
  finished PDF (`pdfPreviewTake`); a failed build closes the blank tab
  (`pdfPreviewFail`, plus a 30 s safety net). Desktop is unchanged. Caveat: the
  Work Order opens its PDF after the send dialog, so on iPad it opens a tab only
  if Safari still counts that tap, else it downloads as before. Tested locally
  with a stubbed `window.open` (iPad, iPad + error, desktop, iPad blocked).
  Confirm on a real iPad.

## Already in good shape
- Every flow that files and emails a PDF does that **first** and downloads
  last: the lease and other TIC agreements, RFQ and Maintenance Request
  contracts, and `fileContractPdf`. So the iPad download suspension can't lose
  a signed document. The only exception is the Capital Projects claim export
  (H1).
- All pads take finger and Apple Pencil input (touch events, `touch-action:
  none`, `preventDefault`). The lease pads also offer Type (Georgia, built into
  iPadOS) and Wet / paper signing.
- The lease agreement card fits every iPad size. Generate PDF stays reachable,
  and the AI button stays hidden while it's open.
- jsPDF and pdf-lib load from the cached CDN, so after one online visit,
  generating PDFs works offline (Phase O1).

## Still to check on a real iPad
- Sign with Apple Pencil and with a finger, generate the lease, and compare the
  initials in the PDF with what was drawn (P1).
- Print a Score Report (P2), a key tag (P3) and the User Agreement (P4).
