# iPad test checklist

Dec 13, 2026 · companion to `AUDIT_IPAD_2026-12.md`

This checklist confirms on a real iPad the fixes from the December 2026 iPad audit that could only be simulated in testing. Work top to bottom; it takes about an hour. Tick each item as it passes, and note anything that fails (see Reporting results at the end).

## Before you start

- [ ] Use an iPad without a Home button (iPad Air, iPad Pro or iPad mini), on the latest iPadOS, with an Apple Pencil if you have one
- [ ] Open the app in Safari at the nation's address and sign in as a staff member who can edit units, Maintenance Requests and contractors
- [ ] Use a test unit, test tenant and test contractor for anything that saves or signs, so no real records change
- [ ] Check Safari's pop-up blocker is ON (Settings > Apps > Safari > Block Pop-ups), as it is by default — the fixes are meant to work with it on
- [ ] Note the iPad model and iPadOS version (Settings > General > About) for the report

## Printing and PDFs

Every one of these should open in a new tab with one tap. A tap that does nothing, or a file that downloads instead of opening, is a fail.

- [ ] **Document Library:** open a unit's Documents tab and tap a PDF's name — it opens in a new tab (H2)
- [ ] **Maintenance Request files:** open a file attached to a Maintenance Request, and a payment invoice on its Payments tab — each opens in a new tab (H2)
- [ ] **Capital Project documents:** open a grant agreement and an expense document — each opens in a new tab (H2)
- [ ] **Maintenance Request print:** tap Print on a Maintenance Request — the branded PDF opens in a new tab, not a download (P6)
- [ ] **Application preview:** on an application's Review step, tap the print button — the PDF opens in a new tab (P6)
- [ ] **Contractor Agreement:** on a contractor card, tap Print, then in the email dialog tap Preview — both open in a new tab (P6)
- [ ] **Work Order:** tap Work Order and pick recipients — the PDF opens in a tab or downloads; either is acceptable, note which (P6)
- [ ] **Score Report and RFQ preview:** print each — a new tab opens and the iPad print sheet shows the right document, not the app page behind it (P2)
- [ ] **Finance voucher** (only if Finance is on): print a voucher — same as above (P2)
- [ ] **Key tags and metal labels:** print a QR key tag and a metal label — a tab opens showing "Preparing…", then the QR codes (P3)
- [ ] **User Agreement:** tap Print — a tab opens showing every page of the PDF, not just the first (P4)
- [ ] **Funder claim package:** on a Capital Project with a saved payment request, tap Export — one `ClaimPackage.zip` downloads; open it in Files and check it holds the summary PDF plus every supporting document (H1)

## Signing

Use the residential lease on the test tenant's card (Tenant card > generate agreement). Signing there saves a PDF to that tenant's documents, which is why a test tenant matters.

- [ ] **Apple Pencil with a resting hand:** sign a clause's initials with the Pencil while your palm rests on the screen — only the Pencil draws, and the palm leaves no marks (P7)
- [ ] **Finger:** sign another pad with a finger — it draws normally (P7)
- [ ] **Second finger:** while signing with one finger, touch the pad with another — the line doesn't jump or restart (P7)
- [ ] **Scrolling the form:** swipe up and down beside the pads (not on them) — the agreement scrolls without drawing (P5)
- [ ] **Shape in the PDF:** draw a circle on an initials pad, generate the agreement and open the PDF — the circle is round, not squashed sideways (P1)
- [ ] **Sharpness:** in the same PDF, zoom in on a signature — the strokes are crisp (P1)
- [ ] **Reopen a draft:** close the agreement before generating, reopen it — your initials come back round, not stretched (P1)

## Home Screen and offline

Do these in order: the prompt only shows in Safari, and the rest need the Home Screen app.

- [ ] **Install prompt:** on the staff home screen in Safari, an "Add this app to your Home Screen" box appears at the bottom, with Share > Add to Home Screen steps (M1)
- [ ] **Not now:** tap Not now and reload — the box stays hidden (M1)
- [ ] **Add to Home Screen:** follow the steps — the app icon appears, and opening it shows no Safari address bar and no install box (M1)
- [ ] **Bottom bars:** in the Home Screen app, open a unit card and a Maintenance Request — the Save and Cancel buttons sit fully above the home indicator line, not under it (M2)
- [ ] **Floating buttons:** on the home screen, the AI and Help buttons sit above the home indicator too (M2)
- [ ] **Opening offline:** open the app once online, then turn on Airplane Mode, close it and reopen it — it opens and shows the sign-in or home screen instead of a Safari error
- [ ] **Saving offline:** still in Airplane Mode, edit and save a test record — a "saving locally" message shows; turn Airplane Mode off — the change uploads within a minute
- [ ] **Old-upload warning:** can't be tested quickly (needs 3 days unsent); skip unless a device has been offline that long (M1)

## Touch and layout

Check each in both portrait and landscape.

- [ ] **AI button out of the way:** open a unit card, a Maintenance Request, a Tenant card and a Capital Project — the floating AI button is hidden, and tapping anywhere on Save saves (H3)
- [ ] **Card tabs:** in a unit card and a Tenant card in portrait, every tab is visible (they wrap onto a second row if needed) (M3)
- [ ] **Inventory table:** in portrait, the table fits the screen with no column cut off at the right (M3)
- [ ] **Cards view:** on Tenants, switch to Cards — 2 per row in portrait, names not cut off, each card's buttons on one row (M3)
- [ ] **Tenant card strip:** the info tiles at the top of a Tenant card fill full rows with no empty gaps (M3)
- [ ] **Hover highlights:** tap a row or button that changes colour on hover (e.g. a worklist row) — the colour returns to normal on its own within a second (L2)
- [ ] **Field hints:** in a unit card, tap into Major Renovation Year — a dark hint bubble explains the field, and closes when you tap elsewhere (L3)
- [ ] **Button hints:** press and hold a button with a tooltip (e.g. the Tenant card icon on a Tenants row) — a hint appears after about half a second, and letting go does not press the button (L3)
- [ ] **Quick taps still work:** a normal quick tap on the same button opens it, with no hint (L3)
- [ ] **On-screen keyboard:** tap a field near the bottom of a card — the field stays visible above the keyboard while typing (not yet checked anywhere)

## Contractor portal and support tickets

The portal part needs a test contractor who has been invited and has a Maintenance Request assigned. Skip it if the Contractor Portal module is off.

- [ ] **Portal install prompt:** sign in to the Contractor Portal in Safari — after the work-order list loads, the "Add this app to your Home Screen" box appears; Not now here doesn't hide the staff app's box (M1)
- [ ] **Portal file:** open a file attached to the work order — it opens in a new tab
- [ ] **Support ticket device:** in the staff app, avatar menu > Get Help / Report an Issue, file a test ticket — in admin.fnhub.app > Support it shows as Tablet · iPadOS, not a Mac (L1). Resolve the test ticket afterwards.

## Phones (iPhone and Android)

Most of the fixes also apply to phones. Run this shorter pass on one iPhone and one Android phone, with the same test records. On Android, a PDF that downloads instead of opening a preview is normal for Chrome, not a fail.

- [ ] **Opening files:** tap a PDF in a unit's Documents tab — it opens (iPhone: new tab; Android: a tab or a download) (H2)
- [ ] **Print preview:** tap Print on a Maintenance Request — on iPhone the PDF opens in a new tab, not a download (P6)
- [ ] **Signing with a finger:** sign the test lease's initials and signatures — lines follow the finger, a resting thumb or second finger leaves no marks (P7)
- [ ] **Signature shape:** generate the agreement — initials and signatures in the PDF keep the shape you drew (P1)
- [ ] **Hover highlights:** tap a worklist row — its colour returns to normal on its own (L2)
- [ ] **Hints:** tap into a field with a hint and hold a button with a tooltip — the hint shows, fits on screen, and letting go doesn't press the button (L3)
- [ ] **Home Screen prompt:** on the staff home screen in the browser, the Add to Home Screen box appears (iPhone: Share steps; Android: an Install button or menu steps) (M1)
- [ ] **Bottom bars (iPhone):** in the Home Screen app, open a unit card — Save and Cancel sit above the home indicator line (M2)
- [ ] **AI button:** open a unit card — the floating AI button is hidden and doesn't cover Save (H3)
- [ ] **Cards view:** on Tenants, switch to Cards — one card per row, nothing cut off at the right (M3)
- [ ] **Tenant card strip:** the info tiles at the top of a Tenant card show 2 per row with no empty gaps (M3)
- [ ] **Support ticket (Android):** file a test ticket — in admin.fnhub.app > Support it shows as Mobile · Android (L1); resolve it afterwards

## Reporting results

For each item that fails, record:

1. What you tapped, and what happened instead (nothing, a download, the wrong page, a squashed mark)
2. Portrait or landscape, Safari or the Home Screen app
3. A screenshot (top button + volume up), or a photo of the printed or saved PDF

The code in brackets after each item (H1, P6, L3…) points to its entry in the audit report, `AUDIT_IPAD_2026-12.md`, where the fix and its details are recorded.
