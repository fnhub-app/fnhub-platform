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

### M2. Bottom bars may sit under the home indicator in Home Screen mode
14 pages set `viewport-fit=cover`, but only `housing.css` (and the admin
panel) pads for `env(safe-area-inset-*)`. On iPads without a Home button,
installed to the Home Screen, bottom-fixed elements can sit under the home
indicator: modal footers (`.tic-footer`, `.modal-footer`, where Save lives)
and the message box.

Fix: add `padding-bottom: env(safe-area-inset-bottom)` to the shared footer
classes. Verify on a device.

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
- **Minor:** in 3-column card grids (Tenants, Waitlist) at portrait width, long
  names truncate ("Joyce Suth…") and the Maintenance/Files buttons crowd. The
  TIC's 7-tile info strip leaves a lone tile and an empty grey block in
  portrait.

The Finance page wasn't checked: it redirected to the home screen for this
account, so the Finance module appears to be off for this nation.

## Low

- **L1. iPads are recorded as Macs on support tickets.** iPadOS identifies
  itself as a Mac, so `support-widget.js` ≈343–356 and `admin/admin.js`
  ≈3388–3395 label iPads "macOS / Desktop". Fix: treat a Mac report with
  `navigator.maxTouchPoints > 1` as an iPad.
- **L2. Hover colours stick after a tap.** About 30 inline
  `onmouseover`/`onmouseout` style swaps (mostly `shared-data.js`, also
  `tenants.html`) leave the hover look on after a tap until the user taps
  elsewhere. Cosmetic. Move them to CSS `:hover` inside `@media (hover: hover)`.
- **L3. Tooltips can't be seen on touch.** 73 long `title="…"` tooltips are
  invisible on a touchscreen. Any that carry real instructions should be
  visible text instead.
- **L4. (Not iPad-specific, noticed in passing.)** Every page logs a CSP error
  because Cloudflare Web Analytics injects `static.cloudflareinsights.com`,
  which `script-src` doesn't allow. Either allowlist it in `_headers` or turn
  Web Analytics off for the zone.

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
- H1: export a payment request and confirm only the summary PDF arrives.
- H2: open a PDF from a Document Library and watch for a blocked pop-up.
- M2: install to the Home Screen and check the bottom bars.
- The on-screen keyboard: does it cover a focused field near the bottom of a
  card?
- The Finance module, if it's enabled for a nation that uses iPads.
