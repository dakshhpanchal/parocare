# Phase 1 UI — teammate handoff (module + flow)

**Figma screens (all 35 uploaded):**  
https://www.figma.com/design/DtSlcsVWalXaBBWK1Xzs42

Use this doc with the Figma file. Screens are named like `module__NN-name.png` in Figma layers.

---

## How to read this

1. Start with **Primary ops journey** (below) — one spine through the product.
2. Then open **Module catalog** for every screen in that module.
3. Scheduling rule: **click-to-edit + quick actions. No drag-and-drop.**

---

## Primary ops journey (review order)

| Step | Module | Screen file / layer | What teammate should understand |
| --- | --- | --- | --- |
| 1 | Auth | `auth__01-login` | Agency staff sign-in |
| 2 | Auth | `auth__02-accept-invite` | Invite activation |
| 3 | Dashboard | `dashboard__01-ops-home` | Action queue: uncovered, offers, clocks, incidents |
| 4 | Clients | `clients__01-client-list` | Status filters (Inquiry → Discharged) |
| 5 | Clients | `clients__02-client-detail` | Contacts / requirements / locations tabs |
| 6 | Clients | `clients__03-status-change` | Impacted future visits; history preserved |
| 7 | Caregivers | `caregivers__01-caregiver-list` | Employee vs contractor paths |
| 8 | Caregivers | `caregivers__02-caregiver-detail` | Credentials; hard-block if missing |
| 9 | Caregivers | `caregivers__03-time-off-inbox` | Approve/decline; flag affected visits |
| 10 | Scheduling | `scheduling__01-weekly-schedule` | Click cells; **no DnD** |
| 11 | Scheduling | `scheduling__02-visit-drawer-quick-actions` | Drawer + quick actions menu |
| 12 | Scheduling | `scheduling__03-edit-visit-dialog` | Series scope: this / future / series |
| 13 | Scheduling | `scheduling__04-constraint-conflict` | Hard block vs warning + override reason |
| 14 | Scheduling | `scheduling__05-publish-week` | Summary; open shifts stay uncovered |
| 15 | Coverage | `coverage__01-coverage-queue` | Call-offs / escalations |
| 16 | Coverage | `coverage__02-suggestions-and-offers` | Plain-language eligibility; offer vs assign |
| 17 | Caregiver web | `caregiver-web__01-my-schedule` | Mobile web schedule |
| 18 | Caregiver web | `caregiver-web__02-visit-clock` | Clock in/out; GPS/signature OFF defaults |
| 19 | Verification | `verification__01-exception-queue` | Short visit / missing clock-out |
| 20 | Verification | `verification__02-clock-correction` | Correction keeps original evidence |
| 21 | Timesheets | `timesheets__01-periods` | Period list |
| 22 | Timesheets | `timesheets__02-period-detail` | Actual vs payable distinct |
| 23 | Billing | `billing__01-agreements` | Agreement rules (no invented rates) |
| 24 | Billing | `billing__02-invoice-drafts` | Drafts only; no payment collection |
| 25 | Incidents | `incidents__01-incident-list` + `02-detail` | Structured records; no SOS |
| 26 | Reporting | `reporting__01-basic-reports` | Fixed reports only |
| 27 | Identity | `identity__01-staff-list` → `02-invite` → `03-grants` | Staff + permissions |
| 28 | Agency | `agency__01-settings` | Tenant settings |
| 29 | Admin | `admin__01-agency-directory` → `02-detail` → `03-support-session` | Platform only (`apps/admin`) |

Also: `auth__03-notifications-inbox` (offers / schedule / exceptions).

---

## Module catalog

### Auth / shell
- Login → Accept invite → Notifications inbox

### Dashboard
- Ops home (action lists)

### Clients
- List → Detail → Status change (impact preview)

### Caregivers
- List → Detail (credentials) → Time-off inbox

### Scheduling (office)
- Weekly grid → Drawer + quick actions → Edit visit → Conflict/override → Publish  
- **Constraint:** no drag-and-drop until Founder decision

### Coverage
- Queue → Suggestions & offers (employee assign vs contractor offer)

### Caregiver web + verification
- My schedule → Visit clock → Exception queue → Clock correction

### Timesheets + billing
- Periods → Period detail → Agreements → Invoice drafts  
- Keep **actual / employee payable / contractor payable / client billable** distinct

### Incidents / reporting / identity / agency
- Incidents list/detail · Fixed reports · Staff/invite/grants · Settings

### Admin (`apps/admin`)
- Agency directory → Agency detail (activate/suspend) → Support session (time-limited, audited)

---

## Suggested Figma page layout (for editors)

When MCP quota allows (or manually in Figma), create pages:

1. `00 — Start here` (this journey + rules)
2. `01 — Auth`
3. `02 — Dashboard`
4. `03 — Clients`
5. `04 — Caregivers`
6. `05 — Scheduling`
7. `06 — Coverage`
8. `07 — Caregiver web + verification`
9. `08 — Timesheets + billing`
10. `09 — Incidents + reporting`
11. `10 — Identity + agency`
12. `11 — Admin platform`

On each page, place screens **left → right** in the table order above.

---

## Repo paths

- SVGs: `design/phase1-screens/<module>/`
- Inventory: `design/phase1-screens/SCREEN_INVENTORY.md`
- Local `.fig` archive: `design/phase1-screens/fig/Parocare-Phase1-UI-screens.fig`
