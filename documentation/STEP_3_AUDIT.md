# Step 3 audit · Settings and Areas

Read-only audit, 30 December 2026, of branch `fixes` at commit `ab6c09841dcaf82c012ff88abe4bc52bf906fa85`. Nothing here has been implemented. The plan it belongs to is in [REMEDIATION_ROADMAP.md](./REMEDIATION_ROADMAP.md).

> **No application source code and no persistent data was changed.** This audit added two files: this one and `REMEDIATION_ROADMAP.md`. Simulations ran on throwaway in-memory databases.

## Summary

- **Postal-prefix mapping works, but it is easy to end up with a wrong area.** Changing an address's postal code keeps its old area, with no warning. An address moved from Kitsilano to New Westminster stays in West Side.
- **Changing areas can change pay that is already submitted.** Removing an area, editing a drive time or clearing an address's area lowered a submitted timesheet from $75 to as little as $60 in simulation. Approval then fixed the lower amount. The removal dialog doesn't mention pay. This is the highest-risk finding.
- **The reported sample addresses are mapped wrongly by the sample data.** All 12 share one postal code that belongs to no area, and most areas were assigned in rotation.
- **No location is collected from anyone.** The browser is told not to allow it. That matches the founder's rule for contractors. Employee location and geofencing are not approved to build yet.
- **Mandatory credentials do exist**, on the Caregivers page rather than in Settings. A Scheduler can switch the rule off for the whole agency.

| # | Finding | Type | Severity | Status |
|---|---|---|---|---|
| F1 | Area, drive-time and address changes alter unapproved pay and new invoice drafts, without warning | Defect | **High** | Confirmed |
| F2 | Changing a postal code keeps the old area, without warning | Defect, within the approved rule | **Medium** | Confirmed |
| F3 | Removing an area doesn't show how many addresses, caregivers or visits it affects | Missing feature | **Medium** | Confirmed |
| F4 | After an area is removed, records keep pointing at it, and re-adding it doesn't restore them | Defect | **Medium** | Confirmed |
| F5 | A Scheduler can switch off an agency-wide mandatory credential | Decision needed | **Medium** | Confirmed |
| F6 | Sample addresses share one postal code, and areas don't match streets | Defect in sample data | **Medium** | Confirmed |
| F7 | The address form never says the area can be filled in automatically | Defect | Low | Confirmed |
| F8 | A caregiver whose only area was removed is still warned as "outside usual areas" | Defect | Low | Confirmed |
| F9 | Audit entries for areas and settings don't record names, values or counts | Gap | Low | Confirmed |
| F10 | Any text is accepted as a postal code, including `ABC` and Ontario codes with province BC | Defect | Low | Confirmed |
| F11 | Documents describe geofence as an unset setting, but no such setting exists | Documentation | Low | Confirmed |
| F12 | No contractor GPS, client signature or geofence settings | Not approved to build | n/a | Confirmed |

## Scope and method

**In scope:** agency settings, postal prefixes, areas, client and caregiver locations, matching, location collection, and geofencing.

1. Read the requirements, decisions and review listed below.
2. Traced each setting and address from screen to API, service and database.
3. Ran existing tests: 11 backend files on in-memory PGlite (118 passed, 5 PostgreSQL-only cases skipped), the contractor clock test (passed), and the web settings-form tests (9 passed).
4. Ran three simulations through the real API code on in-memory databases, one of them with the demo sample data dated 25 December 2026.
5. Drove a scratch copy of the real address form in a simulated browser (jsdom) to see what it sends.

**Limits**

- Meri's review was not at `documentation/reference/Parocare review – meri list (step by step).pdf`. A copy with the same name was read from the owner's Downloads folder.
- The review cites decision FD-3. No list of FD decisions was found, so its wording is unverified.
- The deployment Meri used, its database and its version were not accessed.
- Browser (Playwright) tests and PostgreSQL runs were not repeated for this audit.

### Files inspected

Large modules were read in the parts that touch settings, areas, addresses, credentials, clocking or travel, not line by line.

| Area | Files |
|---|---|
| Requirements | Both source PDFs, `documentation/DECISIONS.md`, `ARCHITECTURE.md`, `PHASE_1_PLAN.md`, `STEP_2.md`, `SAMPLE_DATA.md`, `DEMO_GUIDE.md`, `HANDOVER.md` (relevant parts), `docs/superpowers/specs/2026-12-15-location-helpers-design.md`, `parocare-web/AGENTS.md`, `parocare-web/docs/PRD-Phase-1.md`, both READMEs |
| Backend settings and areas | `modules/agency/**`, `modules/areas/**`, `modules/operations.ts`, `database/agencies.table.ts` |
| Backend addresses and matching | `modules/clients/**`, `modules/caregivers/**`, `shared/eligibility/policy.ts`, `shared/eligibility/travel.ts`, `modules/scheduling/application/board.ts`, `modules/coverage/application/coverage-service.ts`, `modules/portability/**` |
| Backend clock, pay and billing | `modules/verification/**`, `modules/timesheets/application/timesheet-service.ts`, `modules/billing/application/billing-service.ts` |
| Backend data | Migrations 0004, 0005, 0006, 0007, 0012 and 0015, `scripts/seed-demo.ts` |
| Web | `features/agency/**`, `features/clients/records/{forms.ts,locations-tab.tsx}`, `features/caregivers/profiles/**`, `features/me/my-visit.tsx`, `features/records/form-dialog.tsx`, `next.config.ts` |
| Tests | `location-helpers`, `matching`, `notifications`, `records`, `portability`, `verification`, `sensitive-authorization`, `seed`, `travel`, `eligibility` and `import-rows` in `parocare-backend/tests`; `parocare-web/e2e/matching.spec.ts` |

In the findings, backend paths are relative to `parocare-backend/src` and web paths to `parocare-web/apps/web`.

## Findings by investigation point

### 1. Which settings exist

- **Meri reported:** no toggles for mandatory certificate, contractor GPS, client signature or geofence.
- **Code:** settings are name, timezone, operations email, offer deadline, visit tolerance, pay period, pay-period start and normal travel (`modules/agency/domain/settings.ts:7-20`). Mandatory credentials are a flag on each credential type (`modules/caregivers/domain/caregiver.ts:54`), shown as "Required of every caregiver" under **Caregivers → Credential types** (`src/features/caregivers/profiles/credential-types.tsx:16`).
- **Evidence:** the settings API returned nine fields, none about location or signature. Saving `contractorGpsEnabled`, `clientSignatureRequired` or `geofenceRadiusMeters` was refused with 422.

| Setting | Exists? | Behaviour today |
|---|---|---|
| Mandatory credentials | **Yes**, per credential type | Enforced on the server |
| Contractor GPS | No | Always off |
| Client signature | No | Always off, never asked for |
| Geofence | No | Not built |

- **Root cause:** the mandatory toggle sits where Meri wasn't looking. The other three were deliberately left out of Phase 1.
- **Severity and risk:** Low. Someone may think credentials aren't enforced when they are.
- **Classification:** mandatory credentials, a **findability gap**. The other three, **unresolved product decisions** (F12).
- **Proposed:** link to Credential types from Settings. Optionally state there that contractor GPS and client signature are off. Don't add switches that do nothing.
- **Tests:** the link appears only for people allowed to read credentials; unknown location settings stay refused.

### 2. Tenant scope, storage, authorization and enforcement

- **Meri reported:** nothing specific.
- **Code:** the agency comes from the signed-in account, never the request. Saving settings or areas rechecks authority inside the transaction (`modules/agency/application/settings-service.ts:40-46`, `modules/areas/application/area-service.ts:127-129`). Mandatory credentials are applied in `modules/scheduling/application/board.ts:133` and block in `shared/eligibility/policy.ts:257-270`.

| Setting | Per agency | Stored | Authorized | Enforced on the server |
|---|---|---|---|---|
| Agency settings | Yes | `agencies` row | `agency.settings.update`, rechecked | Yes |
| Areas, prefixes, drive times | Yes | `service_areas`, `area_travel` | `agency.settings.update`, rechecked | Yes, as warnings and pay |
| Mandatory credentials | Yes | `credential_types.mandatory` | `caregivers.credentials.update`, checked once | Yes: blocks assignment. Owners and Admins may override with a reason |

- **Evidence:** another agency got 404 when editing or removing an area, and saw none in its list. A Scheduler got 403 on settings, but **200 when switching off "Criminal record check" as mandatory** (F5).
- **Root cause of F5:** the agency-wide rule shares a permission with everyday credential edits, which Schedulers need.
- **Severity and risk:** Medium. One Scheduler can remove a safety rule for every future assignment. The change is audited.
- **Classification:** isolation and enforcement are sound. F5 is an **unresolved product decision**.
- **Proposed:** if approved, let only Owners and Admins change the mandatory flag, with the same in-transaction recheck.
- **Tests:** a Scheduler can edit a credential but not the mandatory flag; a demoted Admin is refused mid-request; another agency gets 404.

### 3. How postal prefixes work

- **Meri reported:** the area is chosen by hand and the prefixes in Settings aren't used.
- **Code:** a prefix is the first three characters (`modules/areas/domain/area.ts:11-35`), stored as a list on the area (migration 0015). Each belongs to one area (`area-service.ts:146-153`). The lookup is `modules/areas/areas.module.ts:30-37`. Prefixes affect only which area an address gets; matching and pay use the area.
- **Evidence:** a new `V6K` address with no area chosen became West Side. Existing tests cover this for new, edited and imported addresses.
- **Root cause:** the area is filled on the server **after** saving. The form shows only a dropdown reading "No area". Its hint is defined in `src/features/clients/records/forms.ts:139` but never displayed, because `src/features/records/form-dialog.tsx:99-107` ignores hints on dropdowns (F7).
- **Severity and risk:** Low by itself, but it leads people to choose areas by hand.
- **Classification:** "not used" is **not reproduced**. The missing explanation is a **defect** (F7).
- **Proposed:** show the area as the postal code is typed, for example "West Side, from V6K". Display hints on dropdowns.
- **Tests:** form test for the suggestion and the hint; keep the existing API tests.

### 4. Doris's New Westminster address shows West Side

- **Meri reported:** Doris's New Westminster address shows "West Side".
- **Code:** `modules/clients/application/client-service.ts:284-315`. The form always sends the saved area back, and the server treats that as chosen by hand.
- **Evidence:** the sample data has no New Westminster address, so someone typed it in. Results with sample prefixes and postal code `V3L 1A1`:

| How the address was saved | Area |
|---|---|
| New, no area chosen | No area |
| New, West Side chosen by hand | **West Side**, no warning |
| `V6K` address edited to `V3L`; the form sends back the saved area | **West Side**, no warning |
| `V6K` address edited to `V5L`, an East Side prefix | **West Side**, no warning |
| `V6K` address edited to `V3L`, area cleared first | No area |

- **Root cause:** the exact history of Doris's record is **not established**. Automatic mapping with the sample prefixes is ruled out. An area chosen by hand, or an edited address that kept its area (F2), both reproduce it. So would adding a New Westminster prefix to West Side in that agency.
- **Severity and risk:** Medium. A wrong area gives wrong suggestions, drive times, travel pay and client travel charges.
- **Classification:** F2 is a **defect in effect**, but the code follows an approved rule: "the area is filled only if none is chosen and the postal code changed".
- **Proposed:** when the postal code changes and the saved area doesn't match, ask whether to use the suggested area or keep the current one. Nothing is overwritten silently. Correct mapping also needs a New Westminster area with its prefixes. The agency should confirm those; they are usually `V3L` and `V3M`.
- **Tests:** each row above, through both the form and the API.

### 5. Margaret's two addresses

- **Meri reported:** "Daughter's house" has no area, while "Home" shows West Side.
- **Code:** `scripts/seed-demo.ts:453-471, 517-523, 574`.
- **Evidence:** reproduced exactly with the sample data. All 12 sample addresses use `V6H 1C1`, and no sample area lists `V6H`. "Home" is given an area directly, in rotation (West Side, Downtown, East Side by client number). "Daughter's house" is given none, so it stays blank.
- **Root cause:** **established: the sample data** (F6). For example, it puts 845 Burrard Street in East Side and 4105 Dunbar Street in East Side. `DEMO_GUIDE.md` notes the shared postal code, but not that the areas are unrelated to the streets.
- **Severity and risk:** Medium for testing: areas and travel can't be judged on this data. No real client is affected.
- **Classification:** **defect in sample data**. The product did what it was told.
- **Proposed:** give sample addresses realistic postal codes, let prefixes set the areas, and add one New Westminster address plus one deliberately unmapped address. Coordinate with Step 12. Data already in an agency needs correcting by hand, with approval.
- **Tests:** in the seed test, every sample area matches its postal prefix, and the one unmapped address is intentional.

### 6. What happens when an area is removed

- **Meri reported:** a browser confirm box that doesn't say how many addresses are affected.
- **Code:** `area-service.ts:66-76` removes the area and its drive times only. The dialog is `src/features/agency/areas/areas-panel.tsx:221-232`. Pay reads the areas live (`timesheet-service.ts:244`) until the period is approved, as do new invoice drafts (`billing-service.ts:134-141`).
- **Evidence, sample data:** removing West Side affected 10 test and sample addresses and 4 caregivers. The dialog gives no numbers. All 10 addresses still stored the removed area. Re-adding "West Side" with its prefixes did not reconnect them.
- **Evidence, pay:** one caregiver, two one-hour visits, a 30-minute drive, $30 an hour:

| Change | Travel | Caregiver pay |
|---|---|---|
| Timesheet submitted | 30 min | $75.00 |
| Drive time edited from 30 to 10 | 10 min | $65.00 |
| Address's area cleared | 0 min | $60.00 |
| Area removed | 0 min | $60.00 |
| Period then approved | 0 min | **$60.00, now fixed** |

  A new invoice draft for the same work fell from $75 to $60. A draft made earlier kept its amount.

- **Root cause:** travel is recalculated from today's areas, not kept with the visit (F1). There is no impact check (F3). Links aren't cleaned up (F4). The stale caregiver area still counts in `policy.ts:110`, so the caregiver is warned as "outside usual areas" while showing no areas (F8).
- **Severity and risk:** **High for F1:** someone tidying Settings can underpay a caregiver without knowing. The audit entry has no name or count (F9), so finding out later is hard. F3 and F4 Medium, F8 and F9 Low.
- **Classification:** F1, F4 and F8 **defects**; F3 **missing feature**; F9 **gap**. How F1 is fixed needs a decision (question 1).
- **Proposed:**
  1. Before removal, show counts of addresses, caregivers, drive times, upcoming visits and unapproved travel minutes, calculated by the server.
  2. Offer to move the addresses and caregivers to another area.
  3. Recheck the counts when confirming, and refuse if they changed.
  4. Protect travel that has already been worked, as decided in question 1.
  5. Clear stale links in the same transaction, and record names and counts in the audit entry.
- **Tests:** correct counts for this agency only; two people acting at once; pay unchanged after each change in the table; no stale warning; approved periods never change.

### 7. Employee location

- **Meri reported:** employee location isn't collected and the browser doesn't ask, citing §6.3 as an agency ON/OFF setting.
- **Code:** clock-in and clock-out take no location (`modules/verification/presentation/me.routes.ts:96-108`), and `clock_events` has no place to store it (migration 0006, lines 141-161).
- **Evidence:** a clock-in sent with coordinates succeeded, and the coordinates were not stored or returned. No location, accuracy or consent columns exist in the database.
- **Root cause:** deliberately out of Phase 1 so far. §6.3 calls start/end evidence and geofencing something the **engineer proposed**, subject to "applicable privacy/security gates and agency approval".
- **Severity and risk:** none today. Building it without approval would be a **High** privacy risk.
- **Classification:** **unresolved product decision**, not a defect.
- **Where it would go, if approved:**
  - A question on the caregiver's visit screen (`src/features/me/my-visit.tsx`) at the moment of clocking in or out.
  - An optional location on the two clock routes. Clocking must still work without it.
  - A **separate** table for location. `clock_events` rejects updates and deletions, so coordinates stored there could never be deleted under a retention rule.
- **Missing policy:** agency approval, purpose and wording, accuracy, retention and deletion, who may see it (including Parocare support), and what happens when someone refuses.
- **Tests if built:** clocking works when location is refused, unavailable, slow or offline; nothing is collected while the setting is off.

### 8. Browser location permission

- **Meri reported:** the browser never asks.
- **Code and evidence:** no use of the browser location feature exists in the web apps. `next.config.ts:10-13` sends `Permissions-Policy: geolocation=()`, which blocks it, and `parocare-web/e2e/security-headers.spec.ts:28` checks that.
- **Root cause:** deliberate Step 1 security setting.
- **Severity and risk:** none. This is the safe default.
- **Classification:** **working as intended**; asking would be a new feature.
- **Proposed:** leave it. If approved, allow location only for the agency app's own pages, never the admin portal, and ask only when the caregiver clocks in or out.
- **Tests:** keep the header test; if changed, check that admin stays blocked.

### 9. Automatic mapping and manual override

- **Meri suggested:** fill the area from the postal code, with a manual edit if needed.
- **Code and evidence:** **both exist.** A chosen area wins over the prefix (existing test `location-helpers.integration.test.ts:84-91`). Imports use the same rule. Gaps:
  - Filling happens after saving, not while typing (F7).
  - The system doesn't record whether an area was chosen or filled in, which is why F2 can't tell them apart.
  - Any text passes as a postal code (F10): `ABC` was saved, and so was `M5V 2T6` with province BC and area West Side.
- **Root cause:** as in points 3 and 4. The API checks only length (`modules/clients/presentation/client.routes.ts:48`).
- **Severity and risk:** Medium for F2; Low for F7 and F10.
- **Classification:** the feature is **implemented**; filling while typing is a **proposed enhancement**; F10 is a **defect**.
- **Proposed:** the suggestion described in points 3 and 4, plus a postal-code format check on form, API and import. Decide first how to treat existing non-matching codes.
- **Tests:** spacing and lower case accepted; invalid codes explained; a manual choice is kept.

### 10. Geofence radius and telling the caregiver

- **Meri suggested:** a configurable radius, and telling caregivers why location is taken.
- **Code and evidence:** neither exists.
- **Root cause:** not built. Founder document §15 says accuracy and threshold settings must be set under the applicable governance and sets no defaults. `DECISIONS.md` and `PHASE_1_PLAN.md` describe geofence as a setting left blank, but there is no such setting (F11).
- **Dependency:** a radius needs a centre point. Client addresses have no coordinates, so an approved source is needed: a mapping vendor, which would receive client addresses, or a point set by the office.
- **Severity and risk:** none today.
- **Classification:** **proposed enhancement awaiting a decision**; F11 is a **documentation defect**.
- **Proposed:** correct the two documents. If approved, leave the radius blank until the agency sets it, and keep a record of which wording each caregiver was shown.
- **Tests if built:** no radius means no check; the notice comes before the browser question.

### 11. Visits outside the fence

- **Meri suggested:** send them to review, citing FD-3.
- **Code and evidence:** not built. Review reasons are not covered, missed, missing clock-out, late, early, short and long (`modules/verification/domain/review.ts:19-27`).
- **Root cause:** there is no location to compare.
- **Severity and risk:** none today.
- **Classification:** **proposed enhancement awaiting a decision**. The founder requires that unknown or missing location be reviewable, if location is ever used.
- **Proposed:** if approved, add "outside the area" and "location unknown" as review reasons that never block clocking or change recorded times.
- **Tests if built:** inside, outside, near the edge with poor accuracy, and unknown; clock times unchanged.

### 12. Changing prefixes when addresses exist

- **Meri asked:** should old addresses be updated?
- **Code and evidence:** **they are not changed.** After moving `V6J` from West Side to East Side, the existing address stayed in West Side and a new one went to East Side. After adding `V6H`, "Daughter's house" stayed blank, even when opened and saved again. An address fills only when its postal code text changes.
- **Root cause:** a recorded decision: "Existing addresses are never changed in bulk" (`DECISIONS.md`, Postal prefixes).
- **Severity and risk:** Low. Two addresses with the same postal code can be in different areas, and nobody is told.
- **Classification:** **decided**; Meri's question asks whether to reopen it.
- **Proposed:** keep the rule. After a prefix change, list addresses that no longer match and let the office choose which to update. Any update affects travel pay, so F1 comes first.
- **Tests:** nothing changes without confirmation; only chosen addresses change; other agencies are untouched.

### 13. What must stay blocked for contractors

- **Meri asked:** could contractors opt in, opt out at any time, with no effect on offers or ranking? The review says FD-3 put opt-in aside and that a new decision is needed.
- **Code and evidence:** no contractor location is collected, and contractors clock in through the same routes, which take none. Founder scenario L (a contractor clocks without coordinates) already has a test, which passed: `parocare-backend/tests/operations.integration.test.ts:1266`.
- **Root cause:** founder document §2, §6.3 and §15: contractor GPS is OFF at first launch.
- **Severity and risk:** none today. **High** if collected without approval.
- **Classification:** **unresolved product decision.**

**Blocked until the product owner approves in writing:**

- Asking a contractor's browser for location, or storing it.
- A contractor GPS switch, or an opt-in or opt-out.
- Geofence checks on contractor visits.
- Any use of location, or of refusing it, in offers, ranking, eligibility or pay.
- Continuous tracking, for anyone.

If employee location is approved first, the **server** must refuse location for contractor visits, using how the visit was booked (`assignedAs`), and refuse it when that is unknown. Hiding it on screen is not enough.

- **Tests:** keep the scenario L test. If employee location is built, also check that a contractor's coordinates are refused or discarded and never stored.

## Confirmed, unverified and proposed

**Confirmed** by simulation, tests or code: F1–F12, the mapping rules, tenant isolation, and the absence of any location collection.

**Not verified**

- How Doris's address was entered, and which version and prefixes Meri's deployment had.
- What FD-3 says.
- Whether any real agency has already had pay changed by F1.
- The address form in a real browser. The simulated browser sent the saved area back as described.

**Proposed enhancements, not requirements:** area suggestion while typing; a list of addresses that no longer match; reassigning during removal; geofence radius, caregiver notice, out-of-fence review and contractor opt-in.

## Security, privacy and tenant isolation

- **Isolation holds.** Areas, drive times, addresses and settings are limited to the signed-in agency. The database also prevents an address from pointing at another agency's area. Caregiver areas have no such database rule, only a server check, which existing tests cover.
- **Authority holds** for settings and areas, including the recheck during saving. F5 is the exception to decide.
- **Audit is thin** (F9). It records who changed what kind of record and when, not the values. Names of areas and prefixes aren't personal data, so they could be recorded.
- **Location is sensitive.** Coordinates at clock-in reveal clients' homes and staff movements. Support sessions, exports, logs and backups would all need rules first.
- **A mapping vendor would receive client addresses**, which needs a privacy review and a decision on where data is processed.

## Conflicts with requirements and decisions

| Review item | Authority | Outcome |
|---|---|---|
| Employee location as an agency ON/OFF setting, "doc §6.3" | §6.3 calls it an engineer proposal, subject to privacy gates and agency approval | Not a requirement yet. DECISION REQUIRED |
| Contractor opt-in | §2, §6.3, §15: OFF until separately approved | Founder rule wins. DECISION REQUIRED |
| Client signature toggle | Optional, OFF by default, module deferred (§6.3, §14) | Don't build |
| Update old addresses when prefixes change | `DECISIONS.md`: never in bulk | Decision stands unless changed |
| Doris's stale area | `DECISIONS.md`: fill only if none is chosen | Asking the user fits the rule; overwriting would not |
| Geofence toggle missing | `DECISIONS.md` says it is unset until configured, but it can't be configured | Correct the documents |

## Questions for the product owner

All are **OPEN / DECISION REQUIRED**. Questions 1–4 affect the first round of fixes.

1. **Pay after area changes.** Should travel be fixed when a visit is worked, when the timesheet is submitted, or only at approval as now? *Recommended: when submitted, plus a warning before any change that affects open periods.*
2. **Postal code changed, area doesn't match.** Ask the user, or replace the area automatically? *Recommended: ask.*
3. **Removing an area in use.** Allow with a warning, or require moving its addresses first? *Recommended: allow, show the counts and offer to move them.*
4. **Mandatory credentials.** Should Schedulers be able to change the agency-wide rule? *Recommended: Owners and Admins only.*
5. **Prefix changes.** Keep "existing addresses never change in bulk"? *Recommended: keep it, and list the mismatches.*
6. **Employee location.** Approve start/end capture? If so: purpose, wording, accuracy, retention, who sees it, and what refusing means.
7. **Geofence.** Approve it? If so: radius and accuracy, and whether an outside vendor may receive client addresses.
8. **Contractor location.** Keep OFF, or approve an opt-in with no effect on offers, ranking or pay? *Until answered: OFF.*
9. **FD decisions.** Please share the list the review cites, starting with FD-3.
10. **New Westminster.** Which area and prefixes should it use in the affected agency?

## Recommended sequence

| Order | Work | Needs |
|---|---|---|
| 1 | Protect travel pay from later area changes (F1) | Question 1 |
| 2 | Removal impact preview, reassignment, clean-up and audit detail (F3, F4, F8, F9) | Question 3 |
| 3 | Address form: suggestion, mismatch prompt, visible hints, postal-code check (F2, F7, F10) | Question 2 |
| 4 | Mandatory-credential authority, and a link from Settings (F5) | Question 4 |
| 5 | List of addresses that no longer match after a prefix change | Question 5 |
| 6 | Realistic sample addresses and corrected documents (F6, F11) | Nothing |
| 7 | Correct Doris's and other existing addresses, by hand or with an approved list | Question 10, after 1 and 3 |
| 8 | Employee location, then geofence and review | Questions 6, 7 and a privacy review |
| 9 | Contractor location | Question 8. Blocked until then |

Item 6 can start at any time. Items 1–5 may need a database migration, which this audit did not create.

## Test plan and acceptance criteria

**Suites:** backend on PGlite **and** PostgreSQL (for simultaneous changes), web form tests, and Playwright for the address form and area removal.

Step 3 is ready for its independent audit when:

- [ ] No area, prefix, drive-time or address change alters pay or billing in a way the approved rule forbids. The table in point 6 is a regression test.
- [ ] Approved timesheets and existing invoice drafts never change.
- [ ] Removing an area shows correct counts first, leaves no stale links, and is audited with name and counts.
- [ ] Changing a postal code never leaves a mismatched area without the user choosing it.
- [ ] A New Westminster address gets the New Westminster area once the agency defines one, and otherwise "No area".
- [ ] Both of Margaret's sample addresses have areas that match their postal codes.
- [ ] A manual area choice is still kept.
- [ ] Only the approved roles can change a mandatory credential.
- [ ] Another agency can't read, count or change any area, address or setting.
- [ ] Contractors and employees can clock in and out with no location collected, unless separately approved.
- [ ] No location, signature or geofence feature appears without a recorded decision.
- [ ] `DECISIONS.md` records the answers above, and a human has approved the commit.

## Statement

No application source code, test, configuration, migration, dependency file or existing document was changed. No existing database, Docker volume or record was read or modified. Nothing was staged, committed, pushed or stashed. The unstaged change to `parocare-web/package-lock.json` was there before the audit and is untouched.
