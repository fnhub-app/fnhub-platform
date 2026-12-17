# RRAP On-Reserve: application match (Phase 0)

Built in `funding-rrap.js` (Phase FN 2). The gaps and CMHC questions below still apply.

Checked 2026-12-16 against CMHC's published documents and this repo's code.
No live nation data was read, and nobody signed in to CMHC's portal.

Match key:
- **App**: the app already holds it. Code fills it in.
- **Confirm**: the app can suggest an answer. A person confirms it.
- **Staff**: the app doesn't hold it. A person supplies it.

## What CMHC actually asks for

1. **The portal application**: project details, five yes/no questions, and one entry per home.
2. **The RRAP Checklist workbook** (`.xlsx`): homes in priority order with every repair, quantity and cost.
   Six homes per workbook, and 10 visible repair rows per home (10 more are hidden).
3. **The signed Preliminary Agreement**, which comes with the Nation's allocation letter.
4. **A Vendor Information Form**, only if the bank account is new to CMHC.

There is no essay. The portal only asks for an explanation when an answer is "No".

Photos aren't submitted, but must be taken before work starts. Quotes, invoices and occupant
income records must be kept in case CMHC asks.

## Checklist workbook: 20 fields

| Field | Match | Where it comes from |
|---|---|---|
| First Nation name | App | `NATION_CONFIG.display_name` |
| Site visit person | App | `inspections.inspector_name` |
| Their role or title | Confirm | Matching `staff` record, by name |
| Date of site visit | App | `inspections.inspection_date` |
| Allocation amount | Staff | Allocation letter. Enter once per year |
| Address of building | App | Unit `num`, `street`, `city`, `province`, `postal` |
| Who owns the unit | Confirm | **No ownership field.** Suggest from `funder` (`privately_owned`) or `classification` (`Owned`) |
| Unit type | Confirm | Unit `type`. See "Unit types" below |
| Occupant names | App | Unit `assignedName`; co-applicant from the linked application |
| Senior and/or disability | Confirm | Dates of birth, `householdDisability` and `accessibility` on the linked application |
| Income below the limit | Staff | See "Income" below |
| Unit description or GPS | App | Unit `latitude`, `longitude`, `lotNumber` |
| Repair: location | Confirm | **Maintenance request items have no room field** |
| Repair: work description | Confirm | Item `category` + `description`, matched to CMHC's list |
| Repair: additional details | App | Item `description` |
| Repair: mould related | Confirm | `mold` is recorded on the whole request, not each item |
| Repair: quantity | Staff | **Maintenance request items have no quantity field** |
| Repair: cost | App | Item `cost`, or the awarded bid |
| Nation pays above the allocation? | Staff | Council or ED decision |
| Nation pays above the unit maximum? | Staff | Council or ED decision |

**Result: 8 App, 7 Confirm, 5 Staff.**

## Portal questions

| Question | Match | Where it comes from |
|---|---|---|
| Organization and contact | Staff | Already in the Nation's CMHC account |
| Project name | App | Generate, such as "RRAP 2027-2028 Roofs and Heating" |
| Any homes under Section 26, 27, 61 or 95? | Confirm | Section 95 from `funder`. **26, 27 and 61 aren't recorded** |
| Start within 3 months, finish within 12? | Confirm | Request target start and end dates |
| Trades available for those dates? | Confirm | Assigned contractor or RFQ bids |
| Access to the homes? | Staff | |
| Occupant-owned homes: discussed with occupants? | Staff | |
| CMHC has the bank account? Last 4 digits | Staff | Typed into the portal. **Never store it in the app** |
| Each home: address, postal code, lot, coordinates | App | Unit record. Street type and direction need splitting from the street name |
| Each home: land identifier | Staff | Not recorded on units |
| Each home: building name | App | CMHC wants the principal occupant's name here |
| Each home: building type | Confirm | Same as unit type |
| Signed Preliminary Agreement | Staff | Attach it to the application |
| Terms and conditions, Submit | Staff | Always a person |

## Eligibility checks the app can make

| Rule | Check |
|---|---|
| Work can't start before the application is submitted | Exclude completed requests and requests with progress above 0%. Confirm the rest |
| Section 26, 27, 61 and 95 homes: only senior and accessibility work | Use `funder === 'CMHC_95'`, plus a question for the others |
| Household income at or under the limit | Needs a confirmed answer per home |
| $60,000 a home, or 25% more ($75,000) for northern or remote homes, accessibility or senior work | Compare with the home's total |
| No RRAP projects past their deadline | Ask. Later, read it from past applications |
| Senior means 55 or older | Dates of birth |
| Extra bedrooms only where the home is overcrowded | `personsOverStandard`, confirmed |
| Not covered: maintenance, working but old items, light bulbs, air conditioners, furniture, personal belongings, mould from neglect | Flag for review. Never drop an item silently |

After submission, track: reply to CMHC within 10 business days, start within 3 months of approval,
finish within 12, then send the Declaration Form.

## Gaps to close

### Income
The income answer decides whether a home qualifies, and the app can't answer it reliably:
- Only a linked housing application holds amounts. Long-time tenants may have none.
- Household members record an income source but no amount.
- The limit itself is in the allocation letter.
- **Older records may be wrong.** Until a fix made 2026-12-16 (confirm it is deployed), the staff form
  didn't save whether an amount was monthly or yearly, and reopening then saving an application erased
  the amount. Amounts with no period, and blanks, need to be re-entered.

Recommended: record only the answer for each home (at or below the limit, yes or no), who confirmed
it, the date and the proof seen. Don't calculate it from stored amounts, and don't show amounts.

### Unit types
| App | CMHC |
|---|---|
| Detached | Single Dwelling |
| Duplex | Duplex or Semi-Detached: ask |
| 4-plex, 5-plex, 6-plex, Complex | Row or Apartment: ask |
| Mobile | No matching choice: ask CMHC |
| Admin, Band, Commercial | Not a home. Exclude |

### New fields
- Unit: owner (Nation or occupant), and other CMHC section (26, 27 or 61).
- Repair item: room, quantity, mould related. The Renovation Questionnaire already asks for the
  room but doesn't pass it to the request.

None of these need a database migration. Units and maintenance requests keep them in `data`.

## Where AI helps
RRAP needs AI for matching more than writing:
- Match each repair to one of CMHC's 123 location and work-item choices. Staff confirm each one.
  Code rejects anything not on CMHC's list.
- Flag repairs that look ineligible and say why.
- Draft the explanation when a portal answer is "No".

AI gets the category and description only. Names, addresses and incomes stay out of the request,
and code should strip any that appear in a description.

## Filling CMHC's workbook: tested
A filled copy with made-up data kept all the dropdowns and sheet protection, and every answer cell is
unlocked. The method edits the sheet's XML inside the `.xlsx`, so the app can do it with JSZip, which
it already loads. Don't use the app's SheetJS export or openpyxl: openpyxl drops the dropdowns.

Still to check:
- Open a filled copy in Excel and confirm the totals recalculate. The preview used here doesn't do it.
- Unhide rows 30-39 when a home has more than 10 repairs.
- Write yes/no answers exactly as CMHC's list has them: "No " has a trailing space.
- Store the template with its version, so a change by CMHC is noticed.

## Questions for a CMHC specialist
1. Can one workbook list six homes? The Applicant Guide says one form for each unit, but the Delivery
   Guide says to use the tabs for all homes.
2. Is a generated copy of the workbook acceptable?
3. What unit type applies to a mobile home?
4. Must the checklist be signed? The guide says it can be, but the workbook has no signature field.

## Sources
From [CMHC's RRAP page](https://www.cmhc-schl.gc.ca/professionals/project-funding-and-mortgage-financing/funding-programs/all-funding-programs/residential-rehabilitation-assistance-program):
Application Guide (September 2026), Project Delivery Guide (July 2026), Booklet for Repairs and
Adaptations (2023) and the Checklist workbook.
